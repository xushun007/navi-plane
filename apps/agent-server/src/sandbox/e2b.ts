import type { E2BConfig } from "./config.ts";
import { SandboxFailure } from "./failure.ts";
import type { Guest } from "./session.ts";

// Do not inherit process-wide SDK overrides or install API credentials inside a guest.
export async function createE2B(config: E2BConfig): Promise<Guest> {
  if (process.env.E2B_SANDBOX_URL) throw new Error("Unexpected E2B guest override");
  const { Sandbox, CommandExitError, AuthenticationError, RateLimitError, ServiceBusyError } =
    await import("e2b");
  const sandbox = await Sandbox.create(config.template, {
    apiKey: config.apiKey,
    apiUrl: config.apiUrl,
    domain: config.domain,
    debug: false,
    retries: 0,
    requestTimeoutMs: 30000,
    timeoutMs: config.idleSeconds * 1000,
    network: {
      allowPublicTraffic: false,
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
    if (error instanceof AuthenticationError) throw new SandboxFailure("auth");
    if (error instanceof RateLimitError || error instanceof ServiceBusyError)
      throw new SandboxFailure("provider_busy");
    throw new SandboxFailure("create");
  });
  return {
    renew(seconds, signal) {
      return sandbox.setTimeout(seconds * 1000, { signal, requestTimeoutMs: 10000 });
    },
    async upload(data, signal) {
      await sandbox.files.write("/tmp/.navi-restore.json", data, {
        user: "root",
        signal,
        requestTimeoutMs: 30000,
      });
    },
    async run(command, options) {
      const guard = new AbortController();
      const signal = AbortSignal.any([options.signal, guard.signal]);
      let size = 0;
      function received(chunk: string) {
        size += Buffer.byteLength(chunk);
        if (size > options.limit) guard.abort();
        else options.progress?.();
      }
      try {
        const result = await sandbox.commands.run(command, {
          user: options.user,
          cwd: options.cwd,
          signal,
          timeoutMs: options.timeoutMs,
          onStdout: received,
          onStderr: received,
        });
        signal.throwIfAborted();
        return result;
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
    const client = new E2B({
      apiKey: config.apiKey,
      apiUrl: config.apiUrl,
      domain: config.domain,
      debug: false,
      requestTimeoutMs: 12000,
      retries: 0,
    });
    await client.Sandbox.list({ limit: 1 }).nextItems();
    return "ready";
  } catch (error) {
    return error instanceof AuthenticationError ? "unauthorized" : "unavailable";
  }
}
