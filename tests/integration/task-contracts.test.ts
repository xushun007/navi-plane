import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { taskSpec } from "../../packages/protocol/src/public.ts";

it.skipIf(!process.env.NAVI_TEST_DATABASE_URL)(
  "pins a published input to its owner and digest before admitting a task",
  async () => {
    vi.stubEnv("DATABASE_URL", process.env.NAVI_TEST_DATABASE_URL);
    const store = await import("../../apps/control-plane/src/storage.ts");
    const owner = { tenantId: randomUUID(), ownerId: "one" };
    try {
      const source = await store.submit(owner, null, "produce", randomUUID());
      if (!source || typeof source === "string") throw Error();
      const lease = await store.claim(source.data.id);
      if (!lease) throw Error();
      const content = "revision A";
      expect(await store.succeed(lease, null, undefined, [{ name: "review.txt", content }])).toBe(
        true,
      );
      const output = (await store.getRun(owner, source.data.id))?.files[0];
      if (!output) throw Error();
      const spec = taskSpec.parse({
        goal: "inspect",
        inputVersion: output.sha256,
        deliverable: "summary",
        criteria: "evidence",
        inputArtifact: { sessionId: source.data.sessionId, fileId: output.id },
      });
      expect(taskSpec.safeParse({ ...spec, inputVersion: "rev-A" }).success).toBe(false);
      const action = { action: "run" as const, revision: 0, instruction: "read" };
      for (const actor of [
        owner,
        { ...owner, ownerId: "two" },
        { ...owner, tenantId: randomUUID() },
      ]) {
        const task = await store.createTask(
          actor,
          randomUUID(),
          actor === owner ? { ...spec, inputVersion: "0".repeat(64) } : spec,
        );
        if (!task || typeof task === "string") throw Error();
        expect(await store.changeTask(actor, task.id, randomUUID(), action, null)).toBe(
          "INVALID_TASK_INPUT",
        );
        expect(await store.getTask(actor, task.id)).toMatchObject({
          count: 0,
          revision: 0,
          sessionId: null,
        });
      }
      const task = await store.createTask(owner, randomUUID(), spec);
      if (!task || typeof task === "string") throw Error();
      const key = randomUUID();
      for (let i = 0; i < 2; i++)
        expect(await store.changeTask(owner, task.id, key, action, null)).toEqual(task);
      const detail = await store.getTask(owner, task.id);
      expect(detail?.count).toBe(1);
      expect(detail?.sessionId).not.toBe(source.data.sessionId);
      if (!detail) throw Error();
      const next = await store.claim(detail.attempts[0].id);
      if (!next) throw Error();
      expect((await store.loadInput(next))?.files).toEqual([
        { name: output.name, data: Buffer.from(content).toString("base64") },
      ]);
      await store.cancelRun(owner, next.id);
      const target = { ref: "b".repeat(64), model: "test", sandbox: true };
      const pinned = taskSpec.parse({
        goal: "review",
        inputVersion: "a".repeat(40),
        inputRepository: "Example/Fixture",
        criteria: "inspect",
        deliverable: "report",
      });
      expect(taskSpec.safeParse({ ...pinned, inputVersion: "HEAD" }).success).toBe(false);
      const review = await store.createTask(owner, randomUUID(), pinned);
      if (!review || typeof review === "string") throw Error();
      expect(await store.changeTask(owner, review.id, randomUUID(), action, null)).toBe(
        "SOURCE_UNSUPPORTED",
      );
      expect(
        await store.changeTask(
          owner,
          review.id,
          randomUUID(),
          { ...action, ref: target.ref },
          target,
        ),
      ).toEqual(review);
      const runId = (await store.getTask(owner, review.id))?.attempts[0].id;
      if (!runId) throw Error();
      const reviewLease = await store.claim(runId);
      if (!reviewLease) throw Error();
      expect((await store.loadInput(reviewLease))?.pinnedSource).toEqual({
        repo: "example/fixture",
        commit: pinned.inputVersion,
      });
      await store.cancelRun(owner, runId);
      const scheduled = await store.createTask(owner, randomUUID(), {
        ...spec,
        sessionId: detail.sessionId ?? undefined,
        stages: ["inspect"],
        startAt: new Date(0).toISOString(),
      });
      if (!scheduled || typeof scheduled === "string") throw Error();
      const { artifacts } = await import(
        "../../apps/control-plane/src/infrastructure/files/artifacts.ts"
      );
      vi.spyOn(artifacts, "get").mockRejectedValueOnce(new Error("missing file"));
      expect(await store.tickTask(() => true)).toBe(true);
      expect(await store.getTask(owner, scheduled.id)).toMatchObject({
        count: 0,
        status: "BLOCKED",
        dispatchError: "INVALID_TASK_INPUT",
      });
      expect(await store.tickTask(() => true)).toBe(false);
    } finally {
      await store.closeStore();
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
    }
  },
);
