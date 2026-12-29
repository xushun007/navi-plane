import {
  defaultSandboxRetentionSeconds,
  type SandboxInfo,
  type SandboxRequest,
  sandboxInfo,
} from "@navi/protocol/internal";
import type { Sandbox } from "e2b";
import { getProxyForUrl } from "proxy-from-env";
import { RecordReader } from "../workspace/work-file.ts";
import type { SandboxAccess } from "./access.ts";
import { bindVolume, mountCheck, storageMetadata, volumeRoot } from "./agenticfs.ts";
import { restoreStream } from "./checkpoint.ts";
import {
  allowsSandboxAction,
  type E2BConfig,
  packageEnvironment,
  sandboxScope,
  volumePath,
} from "./config.ts";
import { SandboxFailure } from "./failure.ts";
import type { Guest } from "./session.ts";

// Do not inherit process-wide SDK overrides or install API credentials inside a guest.
function options(config: E2BConfig) {
  if (process.env.E2B_SANDBOX_URL) throw new Error("Unexpected E2B guest override");
  return {
    // The SDK owns its dispatchers. Select the host-side route once for API and guest RPC.
    proxy: config.apiUrl.startsWith("https://")
      ? getProxyForUrl(config.apiUrl) || undefined
      : undefined,
    apiKey: config.apiKey,
    apiUrl: config.apiUrl,
    domain: config.domain,
    debug: false,
    retries: 0,
    requestTimeoutMs: 30000,
  };
}

// Retain bound SDK handles for private command streams. Discovery must not
// call connect on a paused guest or accidentally extend its lifetime.
const connections = new Map<string, Sandbox>();
function key(config: E2BConfig, sessionId: string, id: string) {
  return JSON.stringify([sandboxScope(config), sessionId, id]);
}

function remember(config: E2BConfig, sessionId: string, sandbox: Sandbox) {
  const name = key(config, sessionId, sandbox.sandboxId);
  connections.delete(name);
  const oldest = connections.keys().next();
  if (connections.size >= 128 && !oldest.done) connections.delete(oldest.value);
  connections.set(name, sandbox);
  return sandbox;
}

async function inspect(
  config: E2BConfig,
  sessionId: string,
  id: string,
  requestTimeoutMs = 30000,
): Promise<SandboxInfo> {
  const { E2B, SandboxNotFoundError } = await import("e2b");
  const client = new E2B(options(config));
  const policy = {
    sandboxScope: sandboxScope(config),
    id,
    idleSeconds: config.idleSeconds,
    retentionSeconds: config.retentionSeconds ?? defaultSandboxRetentionSeconds,
  };
  try {
    const info = await client.Sandbox.getInfo(id, { requestTimeoutMs });
    if (info.sandboxId !== id || info.metadata.naviSession !== sessionId)
      throw new Error("Sandbox ownership mismatch");
    if (info.state !== "running") connections.delete(key(config, sessionId, id));
    return sandboxInfo.parse({
      ...policy,
      state: info.state,
      cpu: info.cpuCount,
      memoryMB: info.memoryMB,
      startedAt: info.startedAt.getTime(),
    });
  } catch (error) {
    if (error instanceof SandboxNotFoundError) {
      connections.delete(key(config, sessionId, id));
      return { ...policy, state: "released" };
    }
    throw error;
  }
}

export async function manageE2B(config: E2BConfig, request: SandboxRequest) {
  const { sessionId, id, action } = request;
  // A foreign account may return 404 for a live sandbox. Guard direct
  // adapter calls too, before any lookup can be mistaken for a release.
  if (!allowsSandboxAction(sandboxScope(config), request))
    throw Error("Sandbox ownership mismatch");
  const { E2B } = await import("e2b");
  const client = new E2B(options(config));
  const info = await inspect(config, sessionId, id);
  if (info.state === "released" || action === "inspect") return info;
  if (action === "destroy") {
    if (!(await client.Sandbox.kill(id))) return inspect(config, sessionId, id);
    connections.delete(key(config, sessionId, id));
    return { ...info, state: "released" as const };
  }
  if (action === "pause" && info.state === "running") await client.Sandbox.pause(id);
  if (action === "resume" && info.state === "paused")
    remember(
      config,
      sessionId,
      await client.Sandbox.connect(id, { timeoutMs: config.idleSeconds * 1000 }),
    );
  const updated = await inspect(config, sessionId, id);
  if (updated.state !== (action === "pause" ? "paused" : "running"))
    throw new Error("Sandbox transition unconfirmed");
  return updated;
}

export async function verifyMount(
  config: E2BConfig,
  guest: Pick<Guest, "run">,
  sessionId?: string,
) {
  if (!config.agenticFS) return;
  const result = await guest
    .run(mountCheck(config.agenticFS, volumePath(config), sessionId), {
      user: "user",
      cwd: "/",
      signal: AbortSignal.timeout(15000),
      timeoutMs: 12000,
      limit: 4096,
    })
    .catch(() => undefined);
  if (result?.exitCode !== 0) throw new SandboxFailure("mount_isolation");
}

export type Binding = { sessionId: string; id?: string; report: (info: SandboxInfo) => void };
export async function createE2B(config: E2BConfig, binding?: Binding): Promise<Guest> {
  const { E2B, AuthenticationError, RateLimitError, ServiceBusyError } = await import("e2b");
  const { Sandbox } = new E2B(options(config));
  if (binding?.id) {
    const current = await inspect(config, binding.sessionId, binding.id);
    if (current.state !== "released") {
      const sandbox = await Sandbox.connect(current.id, { timeoutMs: config.idleSeconds * 1000 });
      const guest = adapter(sandbox, { ...current, state: "running" }, true, config);
      await verifyMount(config, guest, binding?.sessionId);
      remember(config, binding.sessionId, sandbox);
      return guest;
    }
    // A late release observation for this ID must never unlock a replacement
    // that already mounts the same files but has not reported its ID yet.
    if (config.agenticFS) throw new SandboxFailure("create");
    binding.report(current);
  }
  if (config.agenticFS && !binding) throw new SandboxFailure("create");
  const storage = config.agenticFS;
  const named = storage && "volume" in storage ? storage : undefined;
  const allowOut = [...(config.allowedDomains ?? [])];
  if (named?.endpointIp) allowOut.push(`${named.endpointIp}/32`);
  const setup = named && binding ? bindVolume(binding.sessionId, volumePath(config)) : undefined;
  const sandbox = await Sandbox.create(config.template, {
    ...(named && { volumeMounts: { [volumeRoot]: named.volume } }),
    ...(binding && {
      metadata: {
        naviSession: binding.sessionId,
        ...(storage &&
          "accessPoint" in storage &&
          storageMetadata(storage, binding.sessionId, volumePath(config))),
      },
      lifecycle: { onTimeout: "pause" as const },
    }),
    timeoutMs: config.idleSeconds * 1000,
    network: {
      allowPublicTraffic: false,
      ...(allowOut.length && { allowOut }),
      denyOut: config.allowInternet
        ? [
            "127.0.0.0/8",
            "10.0.0.0/8",
            "172.16.0.0/12",
            "192.168.0.0/16",
            "169.254.0.0/16",
            "100.64.0.0/10",
          ]
        : ["0.0.0.0/0"],
    },
  }).catch((error) => {
    if (storage && error instanceof Error && /storage mount permission denied/i.test(error.message))
      throw new SandboxFailure("mount_denied");
    if (error instanceof AuthenticationError) throw new SandboxFailure("auth");
    if (error instanceof RateLimitError || error instanceof ServiceBusyError)
      throw new SandboxFailure("provider_busy");
    throw new SandboxFailure("create");
  });
  try {
    const info = binding ? await inspect(config, binding.sessionId, sandbox.sandboxId) : undefined;
    if (info && info.state !== "running") throw new Error("Not running");
    const guest = adapter(sandbox, info, false, config);
    if (setup) {
      const result = await guest.run(setup, {
        user: "root",
        cwd: "/",
        signal: AbortSignal.timeout(20000),
        timeoutMs: 15000,
        limit: 4096,
      });
      if (result.exitCode !== 0) throw new SandboxFailure("mount_isolation");
    }
    await verifyMount(config, guest, binding?.sessionId);
    if (binding) remember(config, binding.sessionId, sandbox);
    return guest;
  } catch (error) {
    await sandbox.kill().catch(() => false);
    throw error;
  }
}
export function adapter(
  sandbox: Sandbox,
  info: SandboxInfo | undefined,
  reused: boolean,
  config: E2BConfig,
): Guest {
  return {
    info,
    reused,
    renew(seconds, signal) {
      return sandbox.setTimeout(seconds * 1000, { signal, requestTimeoutMs: 10000 });
    },
    async uploadRecords(state, attachments, signal, path = "/tmp/.navi-restore.json") {
      await sandbox.files.write(path, restoreStream(state, attachments), {
        user: "root",
        signal,
        requestTimeoutMs: 0,
      });
    },
    async downloadRecords(path, signal, progress) {
      const stream = await sandbox.files.read(path, {
        format: "stream",
        user: "user",
        signal,
        requestTimeoutMs: 0,
      });
      const reader = new RecordReader();
      const source = stream.getReader();
      try {
        while (true) {
          signal.throwIfAborted();
          const { done, value } = await source.read();
          if (done) break;
          reader.push(Buffer.from(value));
          if (value.length) progress?.();
        }
        return reader.finish();
      } finally {
        await source.cancel().catch(() => {});
      }
    },
    async upload(data, signal, path = "/tmp/.navi-restore.json") {
      await sandbox.files.write(path, data, {
        user: "root",
        signal,
        requestTimeoutMs: 30000,
      });
    },
    async run(command, options) {
      const { CommandExitError } = await import("e2b");
      const guard = new AbortController();
      const signal = AbortSignal.any([options.signal, guard.signal]);
      let size = 0;
      function received(chunk: string) {
        size += Buffer.byteLength(chunk);
        if (size > options.limit) guard.abort();
        else options.progress?.();
      }
      try {
        const handle = await sandbox.commands.run(command, {
          background: true,
          envs: options.user === "user" ? packageEnvironment(config) : {},
          user: options.user,
          cwd: options.cwd,
          signal,
          timeoutMs: options.timeoutMs,
          onStdout: received,
          onStderr: received,
        });
        const stop = () => {
          void handle.kill().catch(() => false);
        };
        if (signal.aborted) stop();
        else signal.addEventListener("abort", stop, { once: true });
        try {
          const result = await handle.wait();
          signal.throwIfAborted();
          return result;
        } finally {
          signal.removeEventListener("abort", stop);
        }
      } catch (error) {
        signal.throwIfAborted();
        if (error instanceof CommandExitError)
          return { exitCode: error.exitCode, stderr: error.stderr, stdout: error.stdout };
        throw error;
      }
    },
    async close() {
      await sandbox.kill({ requestTimeoutMs: 10000 });
    },
  };
}

// Read-only authentication check. Do not print instance identifiers or metadata.
export async function checkE2B(config: E2BConfig) {
  const { E2B, AuthenticationError } = await import("e2b");
  try {
    const client = new E2B({ ...options(config), requestTimeoutMs: 12000 });
    await client.Sandbox.list({ limit: 1 }).nextItems();
    return "ready";
  } catch (error) {
    return error instanceof AuthenticationError ? "unauthorized" : "unavailable";
  }
}

export async function connectTerminal(
  config: E2BConfig,
  sessionId: string,
  id: string,
): Promise<Sandbox> {
  const info = await inspect(config, sessionId, id);
  if (info.state !== "running") throw new Error("Sandbox unavailable");
  const { E2B } = await import("e2b");
  const sandbox = await new E2B(options(config)).Sandbox.connect(id, {
    timeoutMs: config.idleSeconds * 1000,
  });
  await verifyMount(config, adapter(sandbox, info, true, config), sessionId);
  return remember(config, sessionId, sandbox);
}

export function e2bAccess(config: E2BConfig): SandboxAccess {
  return {
    volume: config.agenticFS ? { storage: config.agenticFS, root: volumePath(config) } : undefined,
    lookup: (sessionId, id) => previewGuest(config, sessionId, id),
    async connectService(sessionId, id) {
      const sandbox = await connectTerminal(config, sessionId, id);
      return { run: adapter(sandbox, undefined, true, config).run };
    },
  };
}

async function previewGuest(config: E2BConfig, sessionId: string, id: string) {
  const info = await inspect(config, sessionId, id, 5000);
  if (info.state !== "running") return info.state;
  const sandbox = connections.get(key(config, sessionId, id));
  if (!sandbox) return;
  return {
    run: adapter(sandbox, info, true, config).run,
    async stream(command: string, output: (chunk: string) => void, signal: AbortSignal) {
      const handle = await sandbox.commands.run(command, {
        user: "user",
        cwd: "/",
        background: true,
        stdin: true,
        onStdout: output,
        onStderr: () => {
          throw new Error("Guest tunnel failed");
        },
        timeoutMs: 0,
        requestTimeoutMs: 10000,
        signal,
      });
      return {
        write: (input: Buffer) => handle.sendStdin(input, { signal, requestTimeoutMs: 10000 }),
        wait: () => handle.wait(),
        stop: async () => {
          try {
            await handle.kill();
          } finally {
            await handle.disconnect();
          }
        },
      };
    },
  };
}
