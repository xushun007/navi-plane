import { createHash, randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { taskDetail, type Usage } from "../../packages/protocol/src/public.ts";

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
      async function finishStage(taskId: string, content: string, usage?: Usage) {
        const attempt = (await store.getTask(actor, taskId))?.attempts[0];
        if (!attempt) throw Error("missing stage");
        const lease = await store.claim(attempt.id);
        if (!lease) throw Error("missing lease");
        expect((await store.getRun(actor, attempt.id))?.text).toContain(attempt.instruction);
        expect(await store.succeed(lease, null, usage, [{ name, content }])).toBe(true);
        return attempt.id;
      }
      const stage1 = await finishStage(planned, "verified");
      const firstBrief = (await store.getRun(actor, stage1))?.text;
      expect(firstBrief).toContain("阶段 1/2 · 仅完成本阶段");
      expect(firstBrief).not.toContain("生成报告");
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
      const stage2 = await finishStage(planned, "verified");
      const secondBrief = (await store.getRun(actor, stage2))?.text;
      expect(secondBrief).toContain("阶段 2/2 · 最终阶段");
      expect(secondBrief).toContain("上一阶段第 1 轮已验收（1 份文件）");
      expect(secondBrief).not.toContain("verified");
      expect((await inspect())?.status).toBe("CHECKING");
      await Promise.all([tick(), tick()]);
      expect(await inspect()).toMatchObject({ status: "DELIVERED", revision: 4 });
      expect((await inspect())?.attempts[0].verification).toBe("matched");
      const single = { ...policy, stages: ["一次"], maxRuns: 1 };
      const skipped = (await call("", single)).json().id;
      await tick();
      const skippedRun = await finishStage(skipped, "verified");
      expect((await store.getTask(actor, skipped))?.status).toBe("CHECKING");
      await store.tickTask(() => false);
      await tick();
      const audit = { reason: "OWNER_DISABLED", at: expect.any(String) };
      expect((await call(`/${skipped}`)).json()).toMatchObject({
        status: "REVIEW",
        revision: 2,
        count: 1,
        attempts: [
          { id: skippedRun, verification: null, verificationSkipped: audit, decision: null },
        ],
      });
      const approveSkipped = { ...accept, runId: skippedRun };
      expect((await call(`/${skipped}/actions`, approveSkipped)).statusCode).toBe(409);
      expect(
        (await call(`/${skipped}/actions`, { ...approveSkipped, revision: 2 })).statusCode,
      ).toBe(200);
      expect(await store.getTask(actor, skipped)).toMatchObject({
        status: "DELIVERED",
        attempts: [{ verificationSkipped: audit, decision: "accept", note: accept.note }],
      });
      const paused = (
        await call("", { ...policy, stageChecks: [{ ...autoAccept, stage: 1 }] })
      ).json().id;
      await tick();
      await finishStage(paused, "verified");
      await store.tickTask(() => false);
      await tick();
      expect(await store.getTask(actor, paused)).toMatchObject({
        status: "REVIEW",
        stage: 1,
        count: 1,
        dueAt: null,
        attempts: [{ verificationSkipped: audit, decision: null }],
      });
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
      // A dependent task must not run on partial approval, even if its timer has expired.
      const create = async (extra: object) => {
        const response = await call("", { ...spec, ...extra });
        expect(response.statusCode).toBe(200);
        return String(response.json().id);
      };
      const umbrella = await create({ goal: "父任务" });
      for (const who of [1, 2]) {
        expect(
          (await call("", { ...spec, parentId: umbrella }, randomUUID(), who)).statusCode,
        ).toBe(404);
      }
      const sub = await create({ goal: "子任务", parentId: umbrella });
      expect(await store.getTask(actor, sub)).toMatchObject({
        parent: { id: umbrella, goal: "父任务" },
        sessionId: null,
        count: 0,
      });
      expect(await store.getTask(actor, umbrella)).toMatchObject({
        children: [{ id: sub, state: "open" }],
        status: "DRAFT",
        count: 0,
      });
      expect(
        (await call(`/${sub}/actions`, { action: "cancel", revision: 0, note: "撤销子任务" }))
          .statusCode,
      ).toBe(200);
      expect(await store.getTask(actor, umbrella)).toMatchObject({
        children: [{ id: sub, state: "cancelled" }],
        status: "DRAFT",
        revision: 0,
      });
      const parent = await create({ ...policy, stageChecks: [{ ...autoAccept, stage: 1 }] });
      expect((await call("", { ...spec, dependsOn: [parent] }, randomUUID(), 1)).statusCode).toBe(
        404,
      );
      expect((await call("", { ...spec, dependsOn: [parent, parent] })).statusCode).toBe(400);
      expect(
        (await call("", { ...policy, stageChecks: [{ ...autoAccept, stage: 2 }] })).statusCode,
      ).toBe(400);
      const child = await create({ ...single, dependsOn: [parent, id] });
      expect(await store.getTask(actor, child)).toMatchObject({ status: "WAITING" });
      expect((await call(`/${child}/actions`, run)).json().code).toBe("DEPENDENCY_PENDING");
      await tick();
      await finishStage(parent, "verified");
      await tick();
      expect(await store.getTask(actor, parent)).toMatchObject({ stage: 2, status: "SCHEDULED" });
      expect(await store.getTask(actor, child)).toMatchObject({ status: "WAITING", count: 0 });
      await tick();
      await finishStage(parent, "verified");
      await tick();
      await Promise.all([tick(), tick()]);
      expect(await store.getTask(actor, child)).toMatchObject({ status: "RUNNING", count: 1 });
      await finishStage(child, "verified");
      await tick();
      expect((await store.getTask(actor, child))?.status).toBe("DELIVERED");
      const stopped = await create({ dependsOn: [later] });
      expect(await store.getTask(actor, stopped)).toMatchObject({
        status: "BLOCKED",
        dispatchError: "DEPENDENCY_CANCELLED",
      });
      const cost = { currency: "USD", amount: 0.1 } as const;
      const measured = { input: 1, output: 2, read: 3, write: 4, cost };
      for (const [limits, usage, reason] of [
        [{ maxTokens: 10 }, measured, "TOKEN_LIMIT"],
        [{ maxCost: cost }, measured, "COST_LIMIT"],
        [{ maxCost: { ...cost, currency: "CNY" } }, measured, "COST_UNKNOWN"],
        [{ maxTokens: 20 }, undefined, "USAGE_UNKNOWN"],
      ] as const) {
        const capped = await create({
          ...policy,
          ...limits,
          stageChecks: [{ stage: 1, ...autoAccept }],
        });
        await tick();
        await finishStage(capped, "verified", usage);
        await tick();
        await tick();
        expect(await store.getTask(actor, capped)).toMatchObject({
          count: 1,
          status: "BLOCKED",
          dispatchError: reason,
          budget: { reason, tokens: usage ? 10 : 0 },
        });
        expect((await call(`/${capped}/actions`, { ...run, revision: 3 })).json().code).toBe(
          reason,
        );
      }
      for (const [cap, reason] of [
        [{ maxTokens: 100 }, "USAGE_UNKNOWN"],
        [{ maxCost: { currency: "USD", amount: 10 } }, "COST_UNKNOWN"],
      ] as const) {
        const id = await create({ ...policy, ...cap, stageChecks: [{ stage: 1, ...autoAccept }] });
        await tick();
        const runId = (await store.getTask(actor, id))?.attempts[0].id;
        if (!runId) throw Error("missing attempt");
        const lease = await store.claim(runId);
        if (!lease) throw Error("missing lease");
        expect(
          await store.dispatch(lease, [
            {
              runtimeId: randomUUID(),
              active: 0,
              capacity: 1,
              target: null,
              endpoint: "http://localhost",
            },
          ]),
        ).toBeDefined();
        await store.updateContext(lease, {
          source: "new",
          priorTurns: 0,
          missingTurns: 0,
          recoveredTurns: 0,
          omittedTurns: 0,
          truncatedAnswers: 0,
          transcriptMissing: false,
          modelProgress: { calls: 1, limitHits: 0, input: 1, output: 1, read: 4, write: 4 },
        });
        expect(await store.succeed(lease, null, measured, [{ name, content: "verified" }])).toBe(
          true,
        );
        await tick();
        await tick();
        expect(await store.getTask(actor, id)).toMatchObject({
          count: 1,
          status: "BLOCKED",
          dispatchError: reason,
          budget: { tokens: 10, reason },
        });
      }
      const cumulative = await create({
        ...policy,
        maxCost: { currency: "USD", amount: 0.3 },
        maxRuns: 3,
        stageChecks: [{ stage: 1, ...autoAccept }],
      });
      await tick();
      await finishStage(cumulative, "verified", measured);
      await tick();
      await tick();
      await finishStage(cumulative, "wrong", { ...measured, cost: { ...cost, amount: 0.2 } });
      await tick();
      expect(await store.getTask(actor, cumulative)).toMatchObject({
        budget: { tokens: 20, amount: 0.3, reason: "COST_LIMIT" },
        status: "REVIEW",
      });
      // Corrections are separate, metered turns. A mismatch is not a human rejection.
      for (const invalid of [
        { maxCorrections: 1, autoAccept: undefined },
        { maxCorrections: 4 },
        { maxCorrections: 0 },
      ]) {
        expect((await call("", { ...single, ...invalid })).statusCode).toBe(400);
      }
      const retry = { ...single, maxRuns: 3, maxCorrections: 1 };
      const beforeCorrection = await store.taskEventCursor(actor);
      const correctedTask = await create(retry);
      await tick();
      const original = await finishStage(correctedTask, "wrong");
      await Promise.all([tick(), tick()]);
      const correcting = await store.getTask(actor, correctedTask);
      expect(correcting).toMatchObject({
        status: "RUNNING",
        count: 2,
        attempts: [
          { scheduled: true, correctionOf: original, stage: 1 },
          { verification: "mismatch", decision: null },
        ],
      });
      expect(correcting?.attempts[0].instruction).toContain("内容摘要不符");
      expect(correcting?.attempts[0].instruction).toContain(autoAccept.sha256);
      await finishStage(correctedTask, "verified");
      await tick();
      expect(await store.getTask(actor, correctedTask)).toMatchObject({
        status: "DELIVERED",
        count: 2,
      });

      expect(
        (await store.taskEventPage(actor, beforeCorrection))
          .filter((e) => e.taskId === correctedTask)
          .map((e) => e.type),
      ).toEqual([
        "task.created",
        "task.started",
        "task.checking",
        "task.started",
        "task.checking",
        "task.delivered",
      ]);
      const stagedRetry = await create({
        ...retry,
        stages: policy.stages,
        stageChecks: [{ stage: 1, ...autoAccept }],
      });
      await tick();
      await finishStage(stagedRetry, "wrong");
      await tick();
      await finishStage(stagedRetry, "verified");
      await tick();
      await tick();
      expect(await store.getTask(actor, stagedRetry)).toMatchObject({
        status: "RUNNING",
        stage: 2,
        count: 3,
      });
      await finishStage(stagedRetry, "wrong");
      await tick();
      expect(await store.getTask(actor, stagedRetry)).toMatchObject({ status: "REVIEW", count: 3 });

      const exhausted = await create(retry);
      await tick();
      await finishStage(exhausted, "wrong");
      await tick();
      const again = await finishStage(exhausted, "still wrong");
      await tick();
      expect(await store.getTask(actor, exhausted)).toMatchObject({
        status: "REVIEW",
        count: 2,
        revision: 4,
      });
      expect(
        (await call(`/${exhausted}/actions`, { ...reject, revision: 4, runId: again })).statusCode,
      ).toBe(200);
      await tick();
      expect(await store.getTask(actor, exhausted)).toMatchObject({ status: "CHANGES", count: 2 });

      for (const limit of [
        { maxTokens: 1 },
        { maxCost: cost },
        { maxRuns: 1 },
        { stages: policy.stages, stageChecks: [{ stage: 1, ...autoAccept }], maxRuns: 2 },
      ]) {
        const capped = await create({ ...retry, ...limit });
        await tick();
        await finishStage(capped, "wrong", measured);
        await tick();
        expect(await store.getTask(actor, capped)).toMatchObject({ status: "REVIEW", count: 1 });
      }
      const stale = await create(retry);
      await tick();
      await finishStage(stale, "wrong");
      const changed = await store.submit(actor, session, "another turn", randomUUID());
      if (!changed || typeof changed === "string") throw Error();
      await store.cancelRun(actor, changed.data.id);
      await tick();
      expect(await store.getTask(actor, stale)).toMatchObject({ status: "REVIEW", count: 1 });

      const stoppedRetry = await create({ ...retry, maxCorrections: 2 });
      await tick();
      await finishStage(stoppedRetry, "wrong");
      await tick();
      const pending = (await store.getTask(actor, stoppedRetry))?.attempts[0].id;
      if (!pending) throw Error();
      const lost = await store.claim(pending);
      if (!lost) throw Error();
      await store.finish(lost, "INTERRUPTED");
      await tick();
      expect(await store.getTask(actor, stoppedRetry)).toMatchObject({
        status: "BLOCKED",
        count: 2,
      });
      // Model advice has separate sessions and never changes delivery decisions.
      const advised = await create({ maxRuns: 5 });
      const view = async () => taskDetail.parse((await call(`/${advised}`)).json());
      const advisor = {
        ref: "d".repeat(64),
        model: "review",
        agent: { id: "review", name: "Reviewer", description: "", tools: [] },
      };
      const plan = { action: "advise", purpose: "plan", revision: 0, ref: advisor.ref } as const;
      const planKey = randomUUID();
      expect(
        await store.changeTask(actor, advised, planKey, plan, {
          ...advisor,
          agent: { ...advisor.agent, tools: ["bash"] },
        }),
      ).toBe("TARGET_UNAVAILABLE");
      const propose = () => store.changeTask(actor, advised, planKey, plan, advisor);
      expect(await Promise.all([propose(), propose()])).toEqual([{ id: advised }, { id: advised }]);
      const advisePath = `/${advised}/actions`;
      expect(await view()).toMatchObject({
        status: "ADVISING",
        revision: 1,
        count: 0,
        sessionId: null,
        advice: [{ advisor: "Reviewer" }],
      });
      expect((await call(advisePath, { ...run, revision: 1 })).statusCode).toBe(409);
      async function respondToAdvice(answer: string, taskId = advised) {
        const current = (await store.getTask(actor, taskId))?.advice[0];
        if (!current) throw Error();
        const row = await store.getRun(actor, current.id);
        if (!row) throw Error();
        const brief = await store.download(actor, row.sessionId, row.files[0].id);
        if (!brief) throw Error();
        expect(await store.download(accounts[1], row.sessionId, row.files[0].id)).toBeNull();
        const lease = await store.claim(current.id);
        if (!lease) throw Error();
        await store.append(lease, answer, "delta");
        expect(await store.succeed(lease, null, measured)).toBe(true);
        return JSON.parse(brief.data.toString());
      }
      expect(await respondToAdvice('{"stages":["初稿","检查"]}')).toMatchObject({
        goal: spec.goal,
        remainingRuns: 4,
      });
      const proposal = (await view()).advice[0];
      expect(await view()).toMatchObject({ status: "DRAFT", budget: { tokens: 10 } });
      const adopt = {
        action: "adopt",
        revision: 1,
        runId: proposal.id,
        stages: ["编写初稿", "验收"],
      };
      expect((await call(advisePath, adopt)).statusCode).toBe(200);
      expect(await view()).toMatchObject({
        revision: 2,
        spec: { stages: adopt.stages },
        attempts: [],
      });
      expect((await call(advisePath, { ...adopt, revision: 2 })).json().code).toBe("STALE_PLAN");
      expect(
        (await call(advisePath, { ...run, revision: 2, instruction: "编写初稿" })).statusCode,
      ).toBe(200);
      const subject = await finishStage(advised, "contents", measured);
      const assess = { ...plan, purpose: "assess", revision: 3 } as const;
      expect(await store.changeTask(actor, advised, randomUUID(), assess, advisor)).toEqual({
        id: advised,
      });
      const report = { verdict: "revise", score: 42, evidence: "仅有摘要", gaps: "缺少内容" };
      const evidence = await respondToAdvice(JSON.stringify(report));
      expect(evidence.result.logs).toBeUndefined();
      expect((await call(advisePath, { ...plan, includeLogs: true })).statusCode).toBe(400);
      expect(evidence.latest.id).toBe(subject);
      expect(evidence.result.outputs[0].name).toBe(name);
      expect(JSON.stringify(evidence)).not.toContain("contents");
      const reviewed = await view();
      expect(reviewed.status).toBe("REVIEW");
      expect(reviewed.advice[0].subject).toBe(subject);
      expect(reviewed.advice[0].sessionId).not.toBe(reviewed.sessionId);
      expect(reviewed.advice[0].sessionId).not.toBe(proposal.sessionId);
      const checked = await create({ sessionId: session });
      const checkedPath = `/${checked}/actions`;
      expect((await call(checkedPath, run)).statusCode).toBe(200);
      const prevRun = await finishStage(checked, "old contents");
      const previous = (await store.getTask(actor, checked))?.outputs[0];
      if (!previous) throw Error();
      expect((await call(checkedPath, { ...reject, revision: 1, runId: prevRun })).statusCode).toBe(
        200,
      );
      expect((await call(checkedPath, { ...run, revision: 2 })).statusCode).toBe(200);
      const checkedId = (await store.getTask(actor, checked))?.attempts[0].id;
      if (!checkedId) throw Error();
      const checkedLease = await store.claim(checkedId);
      if (!checkedLease) throw Error();
      const stepId = randomUUID();
      await store.updateSteps(checkedLease, [
        {
          id: stepId,
          tool: "bash",
          command: "pnpm test",
          exitCode: 1,
          status: "failed",
          stdout: "1 failed",
          stderr: "API_KEY=do not disclose",
        },
      ]);
      await store.succeed(checkedLease, null, measured, [
        { name: "chosen.md", content: "only this body" },
        { name: "other.md", content: "do not disclose" },
        { name: "large.txt", content: "a".repeat(60000) },
      ]);
      const outputs = (await store.getTask(actor, checked))?.outputs;
      if (!outputs) throw Error();
      const [chosen, other, large] = outputs;
      const share = (outputIds: string[], key: string = randomUUID()) =>
        store.changeTask(actor, checked, key, { ...assess, outputIds, includeLogs: true }, advisor);
      expect((await call(checkedPath, { ...plan, outputIds: [chosen.id] })).statusCode).toBe(400);
      expect(
        (await call(checkedPath, { ...assess, outputIds: [chosen.id, chosen.id] })).statusCode,
      ).toBe(400);
      expect(await share([previous.id])).toBe("INVALID_EVIDENCE");
      expect(await share([chosen.id, reviewed.outputs[0].id])).toBe("INVALID_EVIDENCE");
      expect(await share([large.id])).toBe("BRIEF_TOO_LARGE");
      const { artifacts } = await import(
        "../../apps/control-plane/src/infrastructure/files/artifacts.ts"
      );
      const missing = vi.spyOn(artifacts, "get").mockRejectedValueOnce(Error("corrupt file"));
      try {
        expect(await share([chosen.id])).toBe("INVALID_EVIDENCE");
      } finally {
        missing.mockRestore();
      }
      expect(await store.getTask(actor, checked)).toMatchObject({
        revision: 3,
        status: "REVIEW",
        advice: [],
      });
      const sharingKey = randomUUID();
      expect(await share([chosen.id], sharingKey)).toEqual({ id: checked });
      expect(await share([chosen.id], sharingKey)).toEqual({ id: checked });
      expect(await share([other.id], sharingKey)).toBe("KEY_CONFLICT");
      const material = await respondToAdvice(JSON.stringify(report), checked);
      expect(material.result.logs.entries).toEqual([
        { stepId, command: "pnpm test", stdout: "1 failed", stderr: "[已隐藏]" },
      ]);
      expect(material.result.verification.attempts).toMatchObject([
        { stepId, kind: "test", outcome: "failed", exitCode: 1 },
      ]);
      expect(material.evidence).toEqual([
        { name: chosen.name, sha256: chosen.sha256, content: "only this body" },
      ]);
      expect(JSON.stringify(material)).not.toContain("do not disclose");
      const finalTask = await store.getTask(actor, checked);
      expect(finalTask?.attempts.map((a) => a.outputs)).toEqual([outputs, [previous]]);
      if (!finalTask?.sessionId) throw Error();
      expect((await store.download(actor, finalTask.sessionId, previous.id))?.data.toString()).toBe(
        "old contents",
      );
      expect(await store.download(accounts[1], finalTask.sessionId, previous.id)).toBeNull();
      expect(finalTask?.advice[0].includedLogs).toBe(true);
      expect(finalTask?.advice[0].evidence).toEqual([chosen]);
      expect(JSON.stringify(finalTask)).not.toContain("only this body");
      expect(finalTask?.status).toBe("REVIEW");
      expect((await call(advisePath, { ...reject, runId: subject, revision: 4 })).statusCode).toBe(
        200,
      );
      expect(
        await store.changeTask(actor, advised, randomUUID(), { ...plan, revision: 5 }, advisor),
      ).toEqual({ id: advised });
      expect((await respondToAdvice('{"stages":["x"],"execute":true}')).latest.note).toBe(
        reject.note,
      );
      expect(
        (
          await call(advisePath, { ...adopt, revision: 6, runId: (await view()).advice[0].id })
        ).json().code,
      ).toBe("STALE_PLAN");
      expect((await view()).spec.stages).toEqual(adopt.stages);
      expect((await call(advisePath, { ...run, revision: 6 })).statusCode).toBe(200);
      await finishStage(advised, "contents");
      expect(
        await store.changeTask(actor, advised, randomUUID(), { ...assess, revision: 7 }, advisor),
      ).toBe("BUDGET_EXHAUSTED");
      const fixed = await create({
        stages: ["A", "B"],
        stageChecks: [{ stage: 1, ...autoAccept }],
      });
      expect(await store.changeTask(actor, fixed, randomUUID(), plan, advisor)).toBe(
        "FIXED_CHECKS",
      );
      const lastSlot = await create({ maxRuns: 1 });
      expect(await store.changeTask(actor, lastSlot, randomUUID(), plan, advisor)).toBe(
        "BUDGET_EXHAUSTED",
      );
      const dynamic = await create({ stages: ["准备", "撰写"], sessionId: session });
      const dynamicPath = `/${dynamic}/actions`;
      expect((await call(dynamicPath, run)).statusCode).toBe(200);
      const prep = await finishStage(dynamic, "prepared");
      expect((await call(dynamicPath, { ...accept, revision: 1, runId: prep })).statusCode).toBe(
        200,
      );
      await tick();
      const draft = await finishStage(dynamic, "draft");
      expect((await call(dynamicPath, { ...reject, revision: 3, runId: draft })).statusCode).toBe(
        200,
      );
      expect(
        await store.changeTask(actor, dynamic, randomUUID(), { ...plan, revision: 4 }, advisor),
      ).toEqual({ id: dynamic });
      const changes = await respondToAdvice('{"stages":["补证据","提交"]}', dynamic);
      expect(changes).toMatchObject({ stage: 2, latest: { note: reject.note } });
      const next = (await store.getTask(actor, dynamic))?.advice[0];
      expect(
        (
          await call(dynamicPath, {
            ...adopt,
            revision: 5,
            runId: next?.id,
            stages: ["找依据", "提交"],
          })
        ).statusCode,
      ).toBe(200);
      expect(await store.getTask(actor, dynamic)).toMatchObject({
        spec: { stages: ["准备", "找依据", "提交"] },
        count: 2,
        stage: 2,
        status: "CHANGES",
      });
      const interrupted = await create({ sessionId: session });
      const route = `/${interrupted}/actions`;
      expect((await call(route, run)).statusCode).toBe(200);
      const stopAttempt = async () => {
        const last = (await store.getTask(actor, interrupted))?.attempts[0].id;
        if (!last) throw Error();
        const lease = await store.claim(last);
        if (!lease) throw Error();
        await store.finish(lease, "INTERRUPTED");
        await tick();
        expect((await store.getTask(actor, interrupted))?.status).toBe("BLOCKED");
        return last;
      };
      const interruptedRun = await stopAttempt();
      const resume = {
        ...run,
        revision: 1,
        continueFrom: interruptedRun,
        instruction: "检查已有成果后继续",
      };
      expect((await call(route, { ...resume, continueFrom: randomUUID() })).statusCode).toBe(409);
      expect((await call(route, resume)).statusCode).toBe(200);
      const secondStop = await stopAttempt();
      expect((await store.getRun(actor, secondStop))?.text).toContain("核对已有成果与副作用");
      const newer = await store.submit(actor, session, "ordinary", randomUUID());
      if (!newer || typeof newer === "string") throw Error();
      await store.cancelRun(actor, newer.data.id);
      expect(
        (await call(route, { ...resume, revision: 2, continueFrom: secondStop })).json().code,
      ).toBe("STALE_CONTINUATION");
      // A failed or explicitly stopped task can only resume on a fresh manual confirmation.
      const recoverable = await create({ sessionId: session, stages: ["检查"] });
      const recoverPath = `/${recoverable}/actions`;
      expect((await call(recoverPath, run)).statusCode).toBe(200);
      const firstId = (await store.getTask(actor, recoverable))?.attempts[0].id;
      if (!firstId) throw Error();
      const firstLease = await store.claim(firstId);
      if (!firstLease) throw Error();
      await store.finish(firstLease, "FAILED", "model");
      await tick();
      expect(await store.getTask(actor, recoverable)).toMatchObject({
        count: 1,
        status: "BLOCKED",
      });
      const recoverInput = { ...resume, continueFrom: firstId };
      const recoverKey = randomUUID();
      const repeats = await Promise.all([
        call(recoverPath, recoverInput, recoverKey),
        call(recoverPath, recoverInput, recoverKey),
      ]);
      expect(repeats.map((r) => r.statusCode)).toEqual([200, 200]);
      const recovered = await store.getTask(actor, recoverable);
      expect(recovered).toMatchObject({ count: 2, status: "RUNNING", stage: 1 });
      const stoppedId = recovered?.attempts[0].id;
      if (!stoppedId) throw Error();
      await store.cancelRun(actor, stoppedId);
      await tick();
      expect(await store.getTask(actor, recoverable)).toMatchObject({
        count: 2,
        status: "BLOCKED",
      });
      expect((await call(recoverPath, { ...recoverInput, revision: 2 })).json().code).toBe(
        "STALE_CONTINUATION",
      );
      expect(
        (await call(recoverPath, { ...recoverInput, revision: 2, continueFrom: stoppedId }))
          .statusCode,
      ).toBe(200);
      const third = (await store.getTask(actor, recoverable))?.attempts[0];
      if (!third) throw Error();
      expect((await store.getRun(actor, third.id))?.text).toContain(resume.instruction);
      await store.cancelRun(actor, third.id);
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
