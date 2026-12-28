import { createHash, randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { taskDetail } from "../../packages/protocol/src/public.ts";

it.skipIf(!process.env.NAVI_TEST_DATABASE_URL)(
  "keeps business tasks independent, scopes admission, and accepts only the reviewed attempt",
  async () => {
    const actor = { tenantId: randomUUID(), ownerId: "one" };
    const accounts = [
      actor,
      { ...actor, ownerId: "two" },
      { ...actor, tenantId: randomUUID() },
    ].map((x, i) => ({ ...x, username: `account${i}`, password: randomUUID() }));
    vi.stubEnv("DATABASE_URL", process.env.NAVI_TEST_DATABASE_URL);
    vi.stubEnv("NAVI_USERS", JSON.stringify(accounts));
    vi.stubEnv("AGENT_TOKEN", randomUUID());
    vi.stubEnv("AGENT_URLS", "http://127.0.0.1:1");
    vi.stubEnv("LOG_LEVEL", "silent");
    const { app } = await import("../../apps/control-plane/src/http/app.ts");
    const store = await import("../../apps/control-plane/src/storage.ts");
    function call(path: string, payload?: object, key: string = randomUUID(), user = 0) {
      const account = accounts[user];
      return app.inject({
        method: payload ? "POST" : "GET",
        url: `/v1/tasks${path}`,
        headers: {
          authorization: `Basic ${Buffer.from(`${account.username}:${account.password}`).toString("base64")}`,
          "idempotency-key": key,
        },
        payload,
      });
    }
    try {
      const chat = await store.submit(actor, null, "ordinary", randomUUID());
      if (!chat || typeof chat === "string") throw Error();
      expect((await call("")).json().items).toEqual([]);
      const spec = { goal: "审查", criteria: "证据明确", inputVersion: "v1", deliverable: "报告" };
      const creation = randomUUID();
      const initial = await call("", spec, creation);
      expect(initial.statusCode).toBe(200);
      const id = initial.json().id;
      expect((await call("", spec, creation)).json().id).toBe(id);
      expect((await call("", { ...spec, goal: "changed" }, creation)).statusCode).toBe(409);
      const path = `/${id}`;
      const read = async () => taskDetail.parse((await call(path)).json());
      expect(await read()).toMatchObject({ sessionId: null, status: "DRAFT", attempts: [] });
      const actions = `${path}/actions`;
      const run = { action: "run", revision: 0, instruction: "检查" };
      for (const who of [1, 2]) {
        expect((await call(path, undefined, randomUUID(), who)).statusCode).toBe(404);
        expect((await call(actions, run, randomUUID(), who)).statusCode).toBe(404);
        expect(
          (await call("", { ...spec, sessionId: chat.data.sessionId }, randomUUID(), who))
            .statusCode,
        ).toBe(404);
      }
      const k = randomUUID();
      const race = await Promise.all([call(actions, run, k), call(actions, run, k)]);
      expect(race.map((x) => x.statusCode)).toEqual([200, 200]);
      expect((await call(actions, run)).statusCode).toBe(409);
      expect((await call(actions, { ...run, instruction: "other" }, k)).statusCode).toBe(409);
      async function complete() {
        const task = await read();
        expect(task.status).toBe("RUNNING");
        const runId = task.attempts[0].id;
        const lease = await store.claim(runId);
        if (!lease) throw Error();
        expect((await store.getRun(actor, runId))?.text).toContain(spec.criteria);
        await store.append(lease, "report", "delta");
        expect(await store.succeed(lease, null)).toBe(true);
        expect((await read()).status).toBe("REVIEW");
        return runId;
      }
      const first = await complete();
      const session = (await read()).sessionId;
      if (!session) throw Error();
      const aside = await store.submit(actor, session, "unrelated conversation", randomUUID());
      if (!aside || typeof aside === "string") throw Error();
      await store.cancelRun(actor, aside.data.id);
      expect(await read()).toMatchObject({ count: 1, status: "REVIEW", attempts: [{ id: first }] });
      expect((await call(actions, { ...run, revision: 1 })).statusCode).toBe(409);
      const reject = { action: "reject", revision: 1, runId: first, note: "缺少行号" };
      expect((await call(actions, reject)).statusCode).toBe(200);
      expect((await read()).status).toBe("CHANGES");
      expect((await call(actions, { ...run, revision: 2 })).statusCode).toBe(200);
      const second = await complete();
      const accept = { action: "accept", revision: 3, runId: first, note: "已核对" };
      expect((await call(actions, accept)).statusCode).toBe(409);
      const decisions = await Promise.all([
        call(actions, { ...accept, runId: second }),
        call(actions, { ...accept, runId: second }),
      ]);
      expect(decisions.map((x) => x.statusCode).sort()).toEqual([200, 409]);
      expect(await read()).toMatchObject({
        status: "DELIVERED",
        count: 2,
        attempts: [
          { id: second, decision: "accept" },
          { id: first, decision: "reject" },
        ],
      });
      expect((await call(actions, { ...run, revision: 4 })).statusCode).toBe(409);
      const bound = (await call("", { ...spec, sessionId: chat.data.sessionId })).json();
      const boundPath = `/${bound.id}`;
      expect((await call(`${boundPath}/actions`, run)).statusCode).toBe(409);
      await store.cancelRun(actor, chat.data.id);
      expect((await call(`${boundPath}/actions`, run)).statusCode).toBe(200);
      const [attempt] = (await call(boundPath)).json().attempts;
      await store.cancelRun(actor, attempt.id);
      expect((await call(boundPath)).json().status).toBe("BLOCKED");
      expect(
        (await call(`${boundPath}/actions`, { revision: 1, action: "cancel", note: "结束" }))
          .statusCode,
      ).toBe(200);
      expect((await call(boundPath)).json().status).toBe("CANCELLED");
      expect((await call("")).json().items).toHaveLength(2);
      const tick = () =>
        store.tickTask((a) => a.tenantId === actor.tenantId && a.ownerId === actor.ownerId);
      const name = "report.md";
      const autoAccept = { name, sha256: createHash("sha256").update("verified").digest("hex") };
      const policy = {
        ...spec,
        sessionId: session,
        stages: ["核对输入", "生成报告"],
        maxRuns: 2,
        startAt: new Date(0).toISOString(),
        autoAccept,
      };
      for (const invalid of [
        { maxRuns: 1 },
        { sessionId: undefined },
        { stages: [] },
        { startAt: "never" },
      ]) {
        expect((await call("", { ...policy, ...invalid })).statusCode).toBe(400);
      }
      const later = (
        await call("", { ...policy, startAt: new Date(Date.now() + 3600000).toISOString() })
      ).json().id;
      await tick();
      expect(await store.getTask(actor, later)).toMatchObject({ status: "SCHEDULED", count: 0 });
      expect((await call(`/${later}/actions`, run)).json().code).toBe("TASK_SCHEDULED");
      expect(
        (await call(`/${later}/actions`, { action: "cancel", revision: 0, note: "撤销" }))
          .statusCode,
      ).toBe(200);
      const planned = (await call("", policy)).json().id;
      const inspect = () => store.getTask(actor, planned);
      await Promise.all([tick(), tick()]);
      expect(await inspect()).toMatchObject({
        count: 1,
        stage: 1,
        attempts: [{ instruction: "核对输入", scheduled: true }],
      });
      async function finishStage(taskId: string, content: string) {
        const attempt = (await store.getTask(actor, taskId))?.attempts[0];
        if (!attempt) throw Error("missing stage");
        const lease = await store.claim(attempt.id);
        if (!lease) throw Error("missing lease");
        expect((await store.getRun(actor, attempt.id))?.text).toContain(attempt.instruction);
        expect(await store.succeed(lease, null, undefined, [{ name, content }])).toBe(true);
        return attempt.id;
      }
      const stage1 = await finishStage(planned, "verified");
      await tick();
      expect((await inspect())?.status).toBe("REVIEW");
      expect(
        (await call(`/${planned}/actions`, { ...accept, revision: 1, runId: stage1 })).statusCode,
      ).toBe(200);
      expect(await inspect()).toMatchObject({ stage: 2, status: "SCHEDULED" });
      await tick();
      expect(await inspect()).toMatchObject({
        count: 2,
        attempts: [{ stage: 2, instruction: "生成报告" }, { stage: 1 }],
      });
      await finishStage(planned, "verified");
      expect((await inspect())?.status).toBe("CHECKING");
      await Promise.all([tick(), tick()]);
      expect(await inspect()).toMatchObject({ status: "DELIVERED", revision: 4 });
      expect((await inspect())?.attempts[0].verification).toBe("matched");
      const single = { ...policy, stages: ["一次"], maxRuns: 1 };
      const mismatch = (await call("", single)).json().id;
      await tick();
      const busy = (await call("", single)).json().id;
      await tick();
      expect(await store.getTask(actor, busy)).toMatchObject({
        status: "BLOCKED",
        dispatchError: "SESSION_BUSY",
        count: 0,
      });
      const bad = await finishStage(mismatch, "unexpected");
      await tick();
      expect(await store.getTask(actor, mismatch)).toMatchObject({
        status: "REVIEW",
        attempts: [{ verification: "mismatch", decision: null }],
      });
      const limited = `/${mismatch}/actions`;
      expect((await call(limited, { ...reject, revision: 2, runId: bad })).statusCode).toBe(200);
      expect((await call(limited, { ...run, revision: 3 })).json().code).toBe("BUDGET_EXHAUSTED");
      const revoked = (await call("", single)).json().id;
      await store.tickTask(() => false);
      expect(await store.getTask(actor, revoked)).toMatchObject({
        dispatchError: "OWNER_DISABLED",
        count: 0,
      });
      expect((await store.getTask(actor, busy))?.count).toBe(0);
      const cloud = await store.createSession(actor, {
        ref: "c".repeat(64),
        model: "cloud",
        sandbox: true,
        cloud: { allowInternet: false },
      });
      const workspace = (await store.getWorkspace(actor, cloud.id))?.workspace;
      if (!workspace) throw Error("missing workspace");
      const linked = (await call("", { ...spec, sessionId: cloud.id })).json();
      expect((await call(`/${linked.id}`)).json()).toMatchObject({
        workspaceId: workspace.id,
        status: "DRAFT",
      });
      await store.changeWorkspace(actor, workspace.id, "archive");
      expect((await call(`/${linked.id}/actions`, run)).json()).toEqual({
        code: "WORKSPACE_ARCHIVED",
      });
      expect((await call(`/${linked.id}`)).json().revision).toBe(0);
      vi.resetModules();
      const restarted = await import("../../apps/control-plane/src/storage.ts");
      try {
        expect(await restarted.getTask(actor, id)).toMatchObject({
          status: "DELIVERED",
          revision: 4,
        });
        expect(await restarted.getTask(accounts[1], id)).toBeUndefined();
      } finally {
        await restarted.closeStore();
      }
    } finally {
      await app.close();
      await store.closeStore();
      vi.unstubAllEnvs();
    }
  },
  25000,
);
