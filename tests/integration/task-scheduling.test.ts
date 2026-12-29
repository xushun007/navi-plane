import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";

it.skipIf(!process.env.NAVI_TEST_DATABASE_URL)(
  "bounds task batches, skips a locked session and admits each due stage once across schedulers",
  async () => {
    vi.stubEnv("DATABASE_URL", process.env.NAVI_TEST_DATABASE_URL);
    const store = await import("../../apps/control-plane/src/storage.ts");
    const { client } = await import(
      "../../apps/control-plane/src/infrastructure/postgres/database.ts"
    );
    const { taskScheduler } = await import(
      "../../apps/control-plane/src/modules/scheduling/worker.ts"
    );
    const actor = { tenantId: randomUUID(), ownerId: "scheduler" };
    const controller = new AbortController();
    const failed = vi.fn();
    const scheduler = () =>
      taskScheduler(controller.signal, (owner) => owner.tenantId === actor.tenantId, failed);
    const a = scheduler(),
      b = scheduler();
    const ids: string[] = [];
    const count = async () => {
      const [row] =
        await client`SELECT count(*)::int AS n FROM task_runs r JOIN tasks t ON t.id=r.task_id WHERE t.tenant_id=${actor.tenantId}`;
      return row.n;
    };
    try {
      let locked = "";
      const name = "verify.md";
      for (let i = 0; i < 60; i++) {
        const start = await store.submit(actor, null, "setup", randomUUID());
        if (!start || typeof start === "string") throw Error("missing session");
        const { sessionId, id } = start.data;
        await store.cancelRun(actor, id);
        if (!i) locked = sessionId;
        const task = await store.createTask(actor, randomUUID(), {
          sessionId,
          goal: "检查",
          inputVersion: "v1",
          deliverable: "报告",
          criteria: "可验证",
          stages: ["检查输入", "生成报告"],
          startAt: new Date(0).toISOString(),
          maxRuns: 2,
          ...(i === 0 && { stageChecks: [{ stage: 1, name, sha256: "a".repeat(64) }] }),
        });
        if (!task || typeof task === "string") throw Error("missing task");
        ids.push(task.id);
      }
      await client.begin(async (tx) => {
        await tx`SELECT id FROM sessions WHERE id=${locked} FOR UPDATE`;
        a.poll();
        await expect.poll(count, { timeout: 5000 }).toBe(6);
        expect((await store.getTask(actor, ids[0]))?.count).toBe(0);
        a.poll();
        await expect.poll(count, { timeout: 5000 }).toBe(12);
      });
      await a.idle();
      expect(await count()).toBe(18);
      const first = await store.getTask(actor, ids[0]);
      if (!first?.attempts[0]) throw Error("missing attempt");
      const lease = await store.claim(first.attempts[0].id);
      if (!lease) throw Error("missing lease");
      expect(await store.succeed(lease, null, undefined, [{ name, content: "different" }])).toBe(
        true,
      );
      for (let i = 0; i < 3; i++) {
        a.poll();
        b.poll();
        await Promise.all([a.idle(), b.idle()]);
      }
      expect(failed).not.toHaveBeenCalled();
      expect(await count()).toBe(60);
      expect((await store.getTask(actor, ids[0]))?.attempts[0].verification).toBe("mismatch");
      for (const id of ids) {
        const task = await store.getTask(actor, id);
        expect(task?.attempts).toHaveLength(1);
        if (task?.status === "RUNNING") await store.cancelRun(actor, task.attempts[0].id);
      }
      const pending =
        await client`SELECT id FROM tasks WHERE tenant_id=${actor.tenantId} AND (check_run IS NOT NULL OR due_at IS NOT NULL)`;
      expect(pending).toHaveLength(0);
    } finally {
      controller.abort();
      await Promise.all([a.idle(), b.idle()]);
      await store.closeStore();
      vi.unstubAllEnvs();
    }
  },
  30000,
);
