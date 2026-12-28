import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { loadRegistry } from "../../apps/agent-server/src/bootstrap/config.ts";
import { grantMount, guardedEvents } from "../../apps/agent-server/src/execution/mount.ts";
import { codexTools } from "../../apps/agent-server/src/harness/codex/tools.ts";
import * as e2b from "../../apps/agent-server/src/sandbox/e2b.ts";
import { prepareGit } from "../../apps/agent-server/src/sandbox/git.ts";
import { cloudSession, type Guest } from "../../apps/agent-server/src/sandbox/session.ts";
import { captureCommand, restoreCommand } from "../../apps/agent-server/src/sandbox/transfer.ts";
import { bashSession } from "../../apps/agent-server/src/tools/bash/bash.ts";
import { openRuntime } from "../../apps/agent-server/src/tools/runtime.ts";
import { readWorkFile } from "../../apps/agent-server/src/workspace/work-file.ts";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
const config = {
  apiKey: "test-key",
  apiUrl: "https://api.example.test",
  domain: "example.test",
  template: "test",
  allowInternet: false,
  idleSeconds: 60,
  maxConcurrent: 1,
};
const state = { files: [], directories: [] };
const ok = { stdout: "", stderr: "", exitCode: 0 };
function fixture() {
  const captured = { directories: [], files: [["/work/a.txt", "NDI="]] };
  const guest = {
    upload: vi.fn<Guest["upload"]>().mockResolvedValue(undefined),
    renew: vi.fn<Guest["renew"]>().mockResolvedValue(undefined),
    close: vi.fn<Guest["close"]>().mockResolvedValue(undefined),
    run: vi.fn<Guest["run"]>(async (command) => {
      if (command === captureCommand()) return { ...ok, stdout: JSON.stringify(captured) };
      if (command === restoreCommand()) return ok;
      if (command === "bad") return { ...ok, exitCode: 7, stderr: "failed" };
      return { ...ok, stdout: "a".repeat(9000) };
    }),
  };
  const create = vi.fn(async () => guest);
  const controller = new AbortController();
  const session = cloudSession(config, controller.signal, create);
  return { create, guest, session, controller, captured };
}
it("serializes cloud commands, checkpoints only successes and rebuilds after rollback", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "navi-cloud-"));
  const { create, guest, session, controller, captured } = fixture();
  try {
    const run = bashSession(
      cwd,
      [{ name: "data.csv", text: "x,42" }],
      controller.signal,
      undefined,
      "test",
      false,
      undefined,
      session,
    );
    expect(create).not.toHaveBeenCalled();
    const changes = vi.fn();
    const [first, failed] = await Promise.all([run("write", changes), run("bad", changes)]);
    expect(first.stdout).toMatch(/\[truncated\]$/);
    expect(failed.exitCode).toBe(7);
    expect(changes).toHaveBeenCalledTimes(1);
    expect(await readWorkFile(cwd, "a.txt")).toBe("42");
    expect(guest.close).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledTimes(1);
    await run("read");
    expect(create).toHaveBeenCalledTimes(2);
    expect(JSON.parse(guest.upload.mock.calls[1][0])).toEqual({
      ...captured,
      attachments: [["data.csv", "x,42"]],
    });
    expect(guest.run).toHaveBeenCalledWith(
      "read",
      expect.objectContaining({ user: "user", cwd: "/work", timeoutMs: 0 }),
    );
  } finally {
    await session.close();
    await rm(cwd, { recursive: true, force: true });
  }
  expect(guest.close).toHaveBeenCalledTimes(2);
});
it("renews active commands beyond idle TTL without replay and cancels the guest", async () => {
  vi.useFakeTimers();
  const { session, guest, controller } = fixture();
  const started = deferred<void>();
  guest.run.mockResolvedValueOnce(ok).mockImplementationOnce(async (_, opts) => {
    started.resolve();
    return new Promise((_, reject) =>
      opts.signal.addEventListener("abort", () => reject(Error("provider detail"))),
    );
  });
  try {
    const task = session.run("long", state, []);
    await started.promise;
    await vi.advanceTimersByTimeAsync(92000);
    expect(guest.renew).toHaveBeenCalledTimes(4);
    controller.abort();
    await expect(task).rejects.toMatchObject({ name: "AbortError" });
    expect(guest.run).toHaveBeenCalledTimes(2);
  } finally {
    await session.close();
    vi.useRealTimers();
  }
  expect(guest.close).toHaveBeenCalledTimes(1);
});
it("reclaims a late allocation and enforces capacity even during creation", async () => {
  const { session, guest, create, controller } = fixture();
  const second = fixture();
  const pending = deferred<typeof guest>();
  create.mockReturnValueOnce(pending.promise);
  try {
    const task = session.run("start", state, []);
    await expect(second.session.run("other", state, [])).rejects.toMatchObject({
      reason: "capacity",
    });
    controller.abort();
    pending.resolve(guest);
    await expect(task).rejects.toMatchObject({ name: "AbortError" });
    expect(guest.run).not.toHaveBeenCalled();
    expect(guest.close).toHaveBeenCalledOnce();
    await second.session.run("other", state, []);
  } finally {
    await session.close();
    await second.session.close();
  }
});
it("discards an invalid checkpoint and hides provider diagnostics", async () => {
  const { session, guest, create } = fixture();
  try {
    guest.run
      .mockResolvedValueOnce(ok)
      .mockResolvedValueOnce(ok)
      .mockResolvedValueOnce({ ...ok, stdout: "invalid" });
    await expect(session.run("write", state, [])).rejects.toMatchObject({ reason: "capture" });
    expect(guest.close).toHaveBeenCalledOnce();
    create.mockRejectedValueOnce(Error(config.apiKey));
    await expect(session.run("retry", state, [])).rejects.toThrow(
      /^Cloud sandbox failure: create\. Check workspace contents\. Previously written files may persist\. Do not automatically repeat commands\.$/,
    );
  } finally {
    await session.close();
  }
});

it("disconnects without destroying a bound guest and reconciles fresh input on reconnect", async () => {
  const { guest, controller } = fixture();
  const info = {
    id: "sbx-example",
    state: "running" as const,
    idleSeconds: 1800,
    retentionSeconds: 604800,
  };
  const report = vi.fn();
  const sessionId = crypto.randomUUID();
  const first = cloudSession(config, controller.signal, async () => ({ ...guest, info }), {
    sessionId,
    report,
  });
  await first.run("write", state, []);
  await first.close();
  expect(report).toHaveBeenCalledWith(info);
  expect(guest.close).not.toHaveBeenCalled();
  const second = cloudSession(
    config,
    controller.signal,
    async (_, binding) => {
      expect(binding?.id).toBe(info.id);
      return { ...guest, info, reused: true };
    },
    { sessionId, report, id: info.id },
  );
  await second.run("bad", state, [["new.txt", "text"]]);
  await second.close();
  expect(guest.close).not.toHaveBeenCalled();
  const [body, , path] = guest.upload.mock.calls[1];
  expect(JSON.parse(body).attachments).toEqual([["new.txt", "text"]]);
  expect(path).toMatch(/^\/tmp\/navi-[a-f0-9-]+\.json$/);
});

it("cleans up an unbound allocation on failed restore but keeps an existing guest", async () => {
  for (const reused of [false, true]) {
    const { guest, controller } = fixture();
    const info = {
      id: "sbx-existing",
      state: "running" as const,
      idleSeconds: 1800,
      retentionSeconds: 604800,
    };
    const report = vi.fn();
    guest.upload.mockRejectedValueOnce(Error("upload"));
    const session = cloudSession(
      config,
      controller.signal,
      async () => ({ ...guest, info, reused }),
      { sessionId: crypto.randomUUID(), id: reused ? info.id : undefined, report },
    );
    await expect(session.run("write", state, [])).rejects.toMatchObject({ reason: "restore" });
    await session.close();
    expect(guest.close).toHaveBeenCalledTimes(reused ? 0 : 1);
    expect(report).not.toHaveBeenCalled();
  }
});

it("prevents a second command and successful publication after losing a bound command stream", async () => {
  const { guest, controller } = fixture();
  const info = {
    id: "sbx-test",
    state: "running" as const,
    idleSeconds: 1800,
    retentionSeconds: 604800,
  };
  const session = cloudSession(config, controller.signal, async () => ({ ...guest, info }), {
    sessionId: crypto.randomUUID(),
    report: vi.fn(),
  });
  guest.run.mockResolvedValueOnce(ok).mockRejectedValueOnce(Error("connection lost"));
  try {
    await expect(session.run("write", state, [])).rejects.toMatchObject({ reason: "execute" });
    expect(() => session.assertSettled()).toThrow();
    await expect(session.run("next", state, [])).rejects.toMatchObject({ reason: "execute" });
    expect(guest.run).toHaveBeenCalledTimes(2);
  } finally {
    await session.close();
  }
});

it("blocks publication and retries after losing the first shared mount response", async () => {
  const create = vi.fn(async () => {
    throw Error("connection lost");
  });
  const agenticFS = {
    accessPoint: "test:/",
    role: "test",
    vpcId: "test",
    securityGroupId: "test",
    vSwitchId: "test",
  };
  const session = cloudSession({ ...config, agenticFS }, new AbortController().signal, create, {
    sessionId: crypto.randomUUID(),
    report: vi.fn(),
  });
  try {
    await expect(session.run("write", state, [])).rejects.toMatchObject({ reason: "create" });
    expect(() => session.assertSettled()).toThrow();
    await expect(session.run("next", state, [])).rejects.toMatchObject({ reason: "execute" });
    expect(create).toHaveBeenCalledTimes(1);
  } finally {
    await session.close();
  }
});

it("binds Codex Bash to persistent /work without uploading a stale snapshot or checkpointing", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "navi-codex-cloud-"));
  const { guest, controller } = fixture();
  const agent = {
    id: "dev",
    name: "Dev",
    harness: "codex",
    model: "test",
    instructions: "Help.",
    tools: ["bash"],
    skills: ["review-guide"],
  };
  const settings = {
    NAVI_CODEX_MODEL: "test",
    NAVI_CODEX_BASE_URL: "https://model.example/v1",
    NAVI_CODEX_API_KEY: "test",
    NAVI_AGENTS: JSON.stringify([agent]),
  };
  const registry = loadRegistry({
    ...settings,
    SANDBOX_PROVIDER: "e2b",
    SANDBOX_API_KEY: "fake",
    SANDBOX_API_URL: "https://api.agent.example",
    SANDBOX_DOMAIN: "cn-hangzhou.sandbox.aliyuncs.com",
    SANDBOX_AGENTICFS_ACCESS_POINT: "ap-abc.fs-abc.cn-hangzhou.nas.aliyuncs.com:/",
    SANDBOX_ROLE_ARN: "acs:ram::1234567890123456:role/sandbox-role",
    SANDBOX_VPC_ID: "vpc-abc",
    SANDBOX_SECURITY_GROUP_ID: "sg-abc",
    SANDBOX_VSWITCH_ID: "vsw-abc",
    SANDBOX_ALLOWED_DOMAINS: "github.com",
  });
  const workspaceGit = {
    repo: "https://github.com/example/project",
    branch: "feature/codex",
    baseCommit: "a".repeat(40),
  };
  const target = registry.capabilities.agents[0];
  const provider = registry.resolve(target);
  if (!provider?.cloud) throw Error("Missing cloud");
  expect(loadRegistry(settings).resolve(target)).toBeNull();
  expect(registry.resolve({ ...target, harness: "Claude Agent SDK" })).toBeNull();
  expect(() => loadRegistry({ ...settings, NAVI_CODEX_API_KEY: "" })).toThrow();
  const sessionId = crypto.randomUUID();
  const info = {
    id: "sbx-existing",
    sandboxScope: registry.sandboxScope,
    state: "running" as const,
    idleSeconds: 1800,
    retentionSeconds: 604800,
  };
  const create = vi.spyOn(e2b, "createE2B").mockResolvedValue({ ...guest, info, reused: true });
  const checkpoint = vi.fn(async () => crypto.randomUUID());
  try {
    const input = {
      runId: crypto.randomUUID(),
      target,
      workspaceGit,
      sessionId,
      sandboxId: info.id,
      sandboxScope: registry.sandboxScope,
      workspaceVersion: null,
      harnessState: null,
      text: "/review-guide inspect",
    };
    const runtime = await openRuntime(input, provider, { cwd, checkpoint }, [], controller.signal);
    try {
      expect(runtime.guidance).toContain("/work/repo");
      expect(runtime.guidance).not.toMatch(/mnt\/data|Only successful commands checkpoint/);
      expect(runtime.guidance).toContain(workspaceGit.branch);
      expect(runtime.selected?.profile.name).toBe("review-guide");
      const tools = codexTools(runtime, controller.signal);
      expect(tools.specs.map((t) => t.name)).toEqual(["bash", "Skill"]);
      expect(create).not.toHaveBeenCalled();
      const events = [];
      const stream = tools.invoke(
        { tool: "bash", callId: "one", arguments: { command: "pwd" } },
        () => {},
      );
      for await (const event of guardedEvents(input, stream, controller.signal)) {
        if (event.type === "mount.request") {
          expect(create).not.toHaveBeenCalled();
          expect(grantMount(input.runId, event.id)).toBe(true);
        }
        events.push(event);
      }
      expect(events.filter((event) => event.type === "mount.request")).toHaveLength(1);
      expect(create).toHaveBeenCalledWith(
        provider.cloud,
        expect.objectContaining({ sessionId, id: info.id }),
      );
      expect(guest.run).toHaveBeenCalledWith(
        prepareGit(workspaceGit),
        expect.objectContaining({ user: "user" }),
      );
      expect(events).toContainEqual({ type: "sandbox", sandbox: info });
      expect(events.at(-1)).toMatchObject({
        type: "step",
        step: { tool: "bash", command: "pwd", status: "success" },
      });
      expect(checkpoint).not.toHaveBeenCalled();
      expect(guest.run.mock.calls.map(([command]) => command)).not.toContain(captureCommand());
      expect(guest.upload.mock.calls[0][0]).toBe(
        JSON.stringify({ directories: [], files: [], attachments: [] }),
      );
      await expect(readWorkFile(cwd, "a.txt")).rejects.toThrow();
    } finally {
      await runtime.close();
    }
  } finally {
    create.mockRestore();
    await rm(cwd, { recursive: true, force: true });
  }
});

it("uses staged cloud transfers and removes staging files even on a failed download", async () => {
  const { guest, controller } = fixture();
  const large = { files: [], directories: Array.from({ length: 2050 }, (_, i) => `/work/dir${i}`) };
  const uploadRecords = vi.fn().mockResolvedValue(undefined);
  const downloadRecords = vi
    .fn()
    .mockResolvedValueOnce(large)
    .mockRejectedValueOnce(Error("connection closed"));
  const session = cloudSession(config, controller.signal, async () => ({
    ...guest,
    uploadRecords,
    downloadRecords,
  }));
  try {
    expect((await session.run("read", large, [])).state).toEqual(large);
    expect(uploadRecords).toHaveBeenCalledTimes(1);
    expect(guest.upload).not.toHaveBeenCalled();
    await expect(session.run("second", large, [])).rejects.toMatchObject({ reason: "capture" });
    expect(downloadRecords).toHaveBeenCalledTimes(2);
    for (const [path] of downloadRecords.mock.calls) {
      expect(path).toMatch(/^\/tmp\/navi-[a-f0-9-]+\.snapshot$/);
      expect(guest.run).toHaveBeenCalledWith(
        `/bin/rm -f -- ${path}`,
        expect.objectContaining({ user: "user" }),
      );
    }
  } finally {
    await session.close();
  }
});

it("rejects explicit use of an unconfigured persistence path before provisioning", async () => {
  const { session, create } = fixture();
  try {
    await expect(session.run("sudo mkdir -p /mnt/data/project", state, [])).rejects.toMatchObject({
      reason: "mount_missing",
    });
    expect(create).not.toHaveBeenCalled();
    await session.run("echo /mnt/database", state, []);
    expect(create).toHaveBeenCalledOnce();
  } finally {
    await session.close();
  }
});

it("does not dispatch the next command after losing the session mount", async () => {
  const { guest, create, controller } = fixture();
  const session = cloudSession(
    { ...config, agenticFS: { volume: "named" } },
    controller.signal,
    create,
  );
  try {
    await session.run("first", state, []);
    guest.run.mockResolvedValueOnce({ ...ok, exitCode: 1 });
    await expect(session.run("second", state, [])).rejects.toMatchObject({
      reason: "mount_isolation",
    });
    expect(guest.run.mock.calls.at(-1)?.[0]).toContain("/proc/self/mountinfo");
    expect(guest.run.mock.calls.some(([command]) => command === "second")).toBe(false);
  } finally {
    await session.close();
  }
});
