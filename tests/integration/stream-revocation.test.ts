import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";

it.skipIf(!process.env.NAVI_TEST_DATABASE_URL)(
  "revokes active Task and idle Run streams without cancelling execution or disconnecting other users",
  async () => {
    const dir = mkdtempSync(join(tmpdir(), "stream-auth-"));
    const file = join(dir, "users.json");
    const tenantId = randomUUID();
    const [owner, peer] = ["owner", "peer"].map((username) => ({
      tenantId,
      username,
      ownerId: username,
      password: randomUUID(),
    }));
    const enable = (enabled: boolean) =>
      writeFileSync(file, JSON.stringify([{ ...owner, disabled: !enabled }, peer]));
    enable(true);
    vi.stubEnv("NAVI_USERS", "");
    vi.stubEnv("NAVI_USERS_FILE", file);
    vi.stubEnv("AGENT_TOKEN", randomUUID());
    vi.stubEnv("DATABASE_URL", process.env.NAVI_TEST_DATABASE_URL);
    vi.stubEnv("LOG_LEVEL", "silent");
    const { app } = await import("../../apps/control-plane/src/http/app.ts");
    const store = await import("../../apps/control-plane/src/storage.ts");
    const signal = AbortSignal.timeout(12000);
    try {
      const origin = await app.listen({ host: "127.0.0.1", port: 0 });
      async function connect(user: typeof owner, path = "/v1/tasks/events") {
        const res = await fetch(origin + path, {
          signal,
          headers: {
            authorization: `Basic ${Buffer.from(`${user.username}:${user.password}`).toString("base64")}`,
          },
        });
        expect(res.status).toBe(200);
        const reader = res.body?.pipeThrough(new TextDecoderStream()).getReader();
        if (!reader) throw Error("missing stream");
        expect((await reader.read()).value).toContain("retry:");
        return reader;
      }
      const chat = await store.submit(owner, null, "keep running", randomUUID());
      if (!chat || typeof chat === "string") throw Error("submission failed");
      const run = await connect(owner, `/v1/runs/${chat.data.id}/events?after=0`);
      const task = await connect(owner);
      const other = await connect(peer);
      enable(false);
      const spec = { goal: "goal", criteria: "check", inputVersion: "v1", deliverable: "report" };
      await store.createTask(owner, randomUUID(), spec);
      await store.createTask(peer, randomUUID(), spec);
      expect((await other.read()).value).toContain("task.created");
      for (const reader of [task, run]) {
        const result = await reader.read().catch((err) => {
          if (signal.aborted) throw err;
          return { done: true };
        });
        expect(result.done).toBe(true);
      }
      expect(await store.eventCursor(owner, chat.data.id)).toMatchObject({ status: "RUNNING" });
      await store.cancelRun(owner, chat.data.id);
      enable(true);
      const fresh = await connect(owner);
      await fresh.cancel();
      await other.cancel();
    } finally {
      await app.close();
      await store.closeStore();
      rmSync(dir, { recursive: true });
      vi.unstubAllEnvs();
    }
  },
  20000,
);
