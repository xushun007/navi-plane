import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { localPrincipal } from "../../identity/provider.ts";

const node = {
  runtimeId: randomUUID(),
  capacity: 4,
  active: 0,
  endpoint: "http://localhost",
  target: null,
};
const url = process.env.NAVI_TEST_DATABASE_URL;
describe.skipIf(!url)("PostgreSQL run leases", () => {
  let store: typeof import("../../storage.ts");
  let sql: ReturnType<typeof postgres>;
  beforeAll(async () => {
    if (!url) throw new Error("Use an isolated test database");
    vi.stubEnv("DATABASE_URL", url);
    sql = postgres(url);
    store = await import("../../storage.ts");
  });
  afterAll(async () => {
    await store.closeStore();
    await sql.end();
    vi.unstubAllEnvs();
  });
  it("rejects an incompatible Session table before applying the baseline", async () => {
    const baseline = await readFile(new URL("./migrations/001.sql", import.meta.url), "utf8");
    await expect(
      sql.begin(async (tx) => {
        await tx`CREATE TEMP TABLE sessions(id uuid) ON COMMIT DROP`;
        await tx.unsafe(baseline);
      }),
    ).rejects.toThrow("Incompatible NaviPlane database");
  });
  async function submit() {
    const session = await store.createSession(localPrincipal, null);
    const result = await store.submit(localPrincipal, session.id, "hello", randomUUID(), [
      { name: "sample.txt", data: "YWJj" },
    ]);
    if (!result || typeof result === "string") throw new Error("Run rejected");
    return result.data.id;
  }
  it("publishes a workspace without native history", async () => {
    const id = await submit();
    const lease = await store.claim(id);
    if (!lease) throw Error("Missing lease");
    const parent = await store.loadInput(lease);
    if (!parent) throw Error("Missing input");
    expect(parent).toMatchObject({ workspaceVersion: null, harnessState: null });
    const publication = { workspaceVersion: randomUUID(), harnessState: null };
    expect(await store.succeed(lease, publication)).toBe(true);
    const result = await store.submit(localPrincipal, parent.sessionId, "next", randomUUID());
    if (!result || typeof result === "string") throw Error("Missing next run");
    const next = await store.claim(result.data.id);
    if (!next) throw Error("Missing lease");
    expect(await store.loadInput(next)).toMatchObject(publication);
    await store.cancelRun(localPrincipal, next.id);
  });
  // Lock waits must not extend an execution lease.
  it.each(["renew", "checkpoint", "success", "dispatch", "delta"])(
    "rejects %s if the lease expires behind an unchanged Run lock",
    async (mode) => {
      const id = await submit();
      const lease = await store.claim(id);
      if (!lease) throw Error("Missing lease");
      const publish = async () => {
        switch (mode) {
          case "renew":
            return store.renew(lease);
          case "checkpoint":
            return store.updateSteps(
              lease,
              [{ id: randomUUID(), tool: "save", status: "success" }],
              randomUUID(),
            );
          case "success":
            return store.succeed(lease, { workspaceVersion: randomUUID(), harnessState: null });
          case "dispatch":
            return store.dispatch(lease, [node]);
          case "delta":
            return store.append(lease, "late", "delta");
        }
      };
      await sql`UPDATE runs SET lease_until=clock_timestamp()+interval '1 second' WHERE id=${id}`;
      let pending: ReturnType<typeof publish> | undefined;
      await sql.begin(async (tx) => {
        await tx`SELECT id FROM runs WHERE id=${id} FOR UPDATE`;
        pending = publish();
        await expect
          .poll(async () => {
            const [row] =
              await tx`SELECT EXISTS(SELECT FROM pg_stat_activity WHERE pg_backend_pid()=ANY(pg_blocking_pids(pid))) AS waiting,lease_until>clock_timestamp() AS valid FROM runs WHERE id=${id}`;
            return row.waiting && row.valid;
          })
          .toBe(true);
        await tx`SELECT pg_sleep(greatest(0,extract(epoch from lease_until-clock_timestamp()))::float8+0.01) FROM runs WHERE id=${id}`;
      });
      await pending;
      const [row] =
        await sql`SELECT status,dispatched,answer,steps,workspace_version,work_checkpoint,lease_until<=clock_timestamp() AS expired FROM runs r JOIN sessions s ON s.id=r."sessionId" WHERE r.id=${id}`;
      await store.cancelRun(localPrincipal, id);
      expect(row).toMatchObject({
        status: "RUNNING",
        dispatched: false,
        answer: "",
        steps: [],
        workspace_version: null,
        work_checkpoint: null,
        expired: true,
      });
    },
  );

  async function expire(id: string) {
    await sql`UPDATE runs SET lease_until=clock_timestamp()-interval '1 second' WHERE id=${id}`;
  }
  it("fences stale writers, including outputs and session pointers", async () => {
    const id = await submit();
    const old = await store.claim(id);
    if (!old) throw new Error("No lease");
    await expire(id);
    expect(await store.renew(old)).toBe(false);
    const next = await store.claim(id);
    if (!next) throw new Error("No replacement");
    expect(await store.dispatch(old, [node])).toBe(undefined);
    expect(await store.dispatch(next, [node])).toBe(node);
    expect(await store.updatePlan(old, [{ title: "stale", status: "pending" }])).toBe(false);
    await store.append(old, "stale", "delta");
    await store.markThinking(old, null);
    await store.updateSteps(old, [{ id: randomUUID(), tool: "save", status: "success" }]);
    await store.finish(old, "FAILED");
    await store.succeed(old, { workspaceVersion: randomUUID(), harnessState: null }, undefined, [
      { name: "bad.txt", content: "bad" },
    ]);
    expect(await store.getRun(localPrincipal, id)).toMatchObject({
      answer: "",
      thinking: null,
      steps: [],
      plan: [],
      status: "RUNNING",
    });
    const [row] =
      await sql`SELECT workspace_version,harness_state,(SELECT count(*)::int FROM run_files WHERE run_id=${id}) AS files FROM sessions WHERE id=(SELECT "sessionId" FROM runs WHERE id=${id})`;
    expect(row).toMatchObject({ workspace_version: null, harness_state: null, files: 1 });
    expect((await store.eventPage(localPrincipal, id, -1)).map((event) => event.type)).toEqual([
      "run.created",
      "run.started",
    ]);
    await store.finish(next, "INTERRUPTED");
    expect((await store.getRun(localPrincipal, id))?.status).toBe("INTERRUPTED");
  });
  it("keeps the last committed plan after cancellation and isolates it by run and owner", async () => {
    const id = await submit();
    const lease = await store.claim(id);
    if (!lease) throw new Error("No lease");
    const first = [{ title: "analyze", status: "pending" as const }];
    const latest = [{ title: "analyze", status: "in_progress" as const }];
    expect(await store.updatePlan(lease, first)).toBe(false);
    await store.dispatch(lease, [node]);
    expect(await store.updatePlan(lease, first)).toBe(true);
    expect(await store.updatePlan(lease, latest)).toBe(true);
    await store.cancelRun(localPrincipal, id);
    expect(await store.updatePlan(lease, latest)).toBe(false);
    expect(await store.updatePlan(lease, [])).toBe(false);
    const saved = await store.getRun(localPrincipal, id);
    if (!saved) throw new Error("Missing run");
    expect(saved).toMatchObject({ status: "CANCELLED", plan: latest, sequence: 4 });
    const outsider = { ...localPrincipal, ownerId: randomUUID() };
    expect(await store.getRun(outsider, id)).toBeUndefined();
    expect(await store.eventPage(outsider, id, -1)).toEqual([]);
    const next = await store.submit(localPrincipal, saved.sessionId, "next", randomUUID());
    if (!next || typeof next === "string") throw new Error("Missing next run");
    expect(next.data.plan).toEqual([]);
    await store.cancelRun(localPrincipal, next.data.id);
    expect((await store.history(localPrincipal, saved.sessionId))?.map((run) => run.plan)).toEqual([
      latest,
      [],
    ]);
  });
  it("publishes missing context only with a fenced SDK success", async () => {
    const target = { model: "fixture", ref: "e".repeat(64) };
    const parent = await store.createSession(localPrincipal, target);
    async function begin(text: string) {
      const result = await store.submit(localPrincipal, parent.id, text, randomUUID());
      if (!result || typeof result === "string") throw new Error("Missing run");
      const lease = await store.claim(result.data.id);
      if (!lease) throw new Error("Missing lease");
      return lease;
    }
    const original = await begin("first user request");
    await store.append(original, "partial output", "delta");
    await store.append(original, "private reasoning", "thinking.delta");
    const checkpoint = randomUUID();
    const step = { id: randomUUID(), tool: "bash", status: "success" } as const;
    await store.updateSteps(original, [step], checkpoint);
    await store.finish(original, "INTERRUPTED");
    await store.updateSteps(original, [step], randomUUID());
    const retry = await begin("continue");
    const input = await store.loadInput(retry);
    expect(input?.workCheckpoint).toBe(checkpoint);
    expect(input?.history).toMatchObject({
      total: 1,
      gaps: 1,
      turns: [{ turn: 1, text: "first user request", answer: null, gap: true }],
    });
    expect(JSON.stringify(input)).not.toMatch(/partial output|private reasoning/);
    await expire(retry.id);
    await store.updateSteps(retry, [step], randomUUID());
    expect(await store.succeed(retry, { workspaceVersion: randomUUID(), harnessState: null })).toBe(
      false,
    );
    const replacement = await store.claim(retry.id);
    if (!replacement) throw new Error("Missing replacement");
    expect((await store.loadInput(replacement))?.history).toEqual(input?.history);
    expect((await store.loadInput(replacement))?.workCheckpoint).toBe(checkpoint);
    const pointer = {
      workspaceVersion: randomUUID(),
      harnessState: { format: "test-v1", ref: "thread:opaque-19" },
    };
    await store.append(replacement, "published", "delta");
    expect(await store.succeed(replacement, pointer)).toBe(true);
    const next = await begin("what did I ask first?");
    expect((await store.loadInput(next))?.workCheckpoint).toBeUndefined();
    expect(await store.loadInput(next)).toMatchObject({
      ...pointer,
      history: { total: 2, gaps: 0 },
    });
    // A pending gap must survive until a successful publication consumes it.
    await sql`UPDATE runs SET context_handled=false WHERE id=${original.id}`;
    expect(await store.loadInput(next)).toMatchObject({
      ...pointer,
      history: {
        gaps: 1,
        turns: [
          { text: "first user request", gap: true },
          { answer: "published", gap: false },
        ],
      },
    });
    await store.cancelRun(localPrincipal, next.id);
    const last = await begin("new task");
    expect((await store.loadInput(last))?.history).toMatchObject({ gaps: 2, total: 3 });
    await store.cancelRun(localPrincipal, last.id);
  });
  it.each(["checkpoint", "completion"])(
    "locks the session before %s racing the next submit",
    async (mode) => {
      const id = await submit();
      const lease = await store.claim(id);
      if (!lease) throw new Error("Missing lease");
      const workspaceVersion = randomUUID();
      const [{ sessionId }] = await sql`SELECT "sessionId" FROM runs WHERE id=${id}`;
      let publication:
        | ReturnType<typeof store.succeed>
        | ReturnType<typeof store.updateSteps>
        | undefined;
      let submission: ReturnType<typeof store.submit> | undefined;
      const available = await sql.begin(async (tx) => {
        await tx`SELECT id FROM sessions WHERE id=${sessionId} FOR UPDATE`;
        const waitForBlock = async (count: number) => {
          await expect
            .poll(
              async () => {
                const [row] = await sql`SELECT count(*)::int AS n FROM pg_stat_activity
            WHERE datname=current_database() AND cardinality(pg_blocking_pids(pid))>0`;
                return row.n;
              },
              { timeout: 3000 },
            )
            .toBeGreaterThanOrEqual(count);
        };
        publication =
          mode === "checkpoint"
            ? store.updateSteps(
                lease,
                [{ id: randomUUID(), tool: "save", status: "success" }],
                workspaceVersion,
              )
            : store.succeed(lease, { workspaceVersion, harnessState: null }, undefined, [
                { name: "result.md", content: "done" },
              ]);
        await waitForBlock(1);
        submission = store.submit(localPrincipal, sessionId, "next", randomUUID());
        await waitForBlock(2);
        // While blocked on Session, neither writer should already hold Run.
        return (await tx`SELECT id FROM runs WHERE id=${id} FOR UPDATE SKIP LOCKED`).length;
      });
      const [published, next] = await Promise.all([publication, submission]);
      expect(available).toBe(1);
      if (mode === "checkpoint") {
        expect(next).toBe("SESSION_BUSY");
        const [saved] =
          await sql`SELECT work_checkpoint,steps FROM sessions s JOIN runs r ON s.id=r."sessionId" WHERE r.id=${id}`;
        expect(saved).toMatchObject({
          work_checkpoint: workspaceVersion,
          steps: [{ tool: "save" }],
        });
        await store.cancelRun(localPrincipal, id);
        return;
      }
      expect(published).toBe(true);
      if (next && typeof next !== "string") await store.cancelRun(localPrincipal, next.data.id);
      else expect(next).toBe("SESSION_BUSY");
      expect((await store.getRun(localPrincipal, id))?.status).toBe("SUCCEEDED");
      const [session] =
        await sql`SELECT workspace_version,harness_state FROM sessions WHERE id=${sessionId}`;
      expect(session.workspace_version).toBe(workspaceVersion);
      expect(session.harness_state).toBeNull();
    },
  );

  it("rejects dispatch after cancellation", async () => {
    const id = await submit();
    const lease = await store.claim(id);
    if (!lease) throw new Error("No lease");
    await store.cancelRun(localPrincipal, id);
    expect((await store.eventPage(localPrincipal, id, 0))[0]).toMatchObject({
      type: "run.finished",
      run: { status: "CANCELLED" },
    });
    expect(await store.dispatch(lease, [node])).toBe(undefined);
    expect(await store.renew(lease)).toBe(false);
    expect(await store.claim(id)).toBeUndefined();
  });

  it("interrupts expired dispatches only and preserves the live owner across startup", async () => {
    const live = await submit();
    const lost = await submit();
    const unstarted = await submit();
    for (const id of [live, lost, unstarted]) {
      const lease = await store.claim(id);
      if (!lease) throw new Error("No lease");
      if (id !== unstarted) expect(await store.dispatch(lease, [node])).toBe(node);
      if (id !== live) await expire(id);
    }
    vi.resetModules();
    const second = await import("../../storage.ts");
    try {
      await Promise.all([store.reconcile(), second.reconcile()]);
      expect((await second.getRun(localPrincipal, live))?.status).toBe("RUNNING");
      expect((await second.getRun(localPrincipal, lost))?.status).toBe("INTERRUPTED");
      expect(await second.claim(lost)).toBeUndefined();
      expect(await second.claim(unstarted)).toBeDefined();
    } finally {
      await second.closeStore();
      await store.cancelRun(localPrincipal, live);
      await store.cancelRun(localPrincipal, unstarted);
    }
  });

  it("restores a committed request after restart and gives only one worker the lease", async () => {
    const id = await submit();
    vi.resetModules();
    const other = await import("../../storage.ts");
    try {
      const leases = await Promise.all([store.claim(), other.claim()]);
      const [winner] = leases.filter((l) => l !== undefined);
      expect(leases.filter(Boolean)).toHaveLength(1);
      expect(winner.id).toBe(id);
      expect(await other.loadInput(winner)).toMatchObject({
        runId: id,
        text: "hello",
        files: [{ name: "sample.txt", data: "YWJj" }],
      });
      await expire(id);
      const replacement = await other.claim();
      if (!replacement) throw new Error("Not reclaimed");
      expect(replacement.fence).not.toBe(winner.fence);
      expect(await other.dispatch(replacement, [node])).toBe(node);
      expect(await store.claim()).toBeUndefined();
    } finally {
      await store.cancelRun(localPrincipal, id);
      await other.closeStore();
    }
  });

  it("reserves different runtimes concurrently and defers when saturated", async () => {
    const nodes = [node, { ...node, runtimeId: randomUUID() }].map((n) => ({ ...n, capacity: 1 }));
    const ids = await Promise.all([submit(), submit(), submit()]);
    try {
      const leases = await Promise.all(
        ids.map(async (id) => {
          const lease = await store.claim(id);
          if (!lease) throw new Error("No lease");
          return lease;
        }),
      );
      const selected = await Promise.all(leases.map((l) => store.dispatch(l, nodes)));
      expect(selected.map((n) => n?.runtimeId).sort()).toEqual(
        [...nodes.map((n) => n.runtimeId), undefined].sort(),
      );
      const idle = selected.indexOf(undefined);
      expect((await store.getRun(localPrincipal, ids[idle]))?.runtimeId).toBeNull();
      expect(await store.renew(leases[idle])).toBe(false);
      await store.cancelRun(localPrincipal, ids[(idle + 1) % 3]);
      await expire(ids[idle]);
      const next = await store.claim(ids[idle]);
      if (!next) throw new Error("No replacement lease");
      expect(await store.dispatch(next, nodes)).toBe(selected[(idle + 1) % 3]);
    } finally {
      await Promise.all(ids.map((id) => store.cancelRun(localPrincipal, id)));
    }
  });

  it.each([
    { name: "offline", nodes: [] },
    { name: "saturated", nodes: [{ ...node, active: node.capacity }] },
    { name: "capacity returned too late", nodes: [node] },
  ])("expires an undispatched run past its queue deadline ($name)", async ({ nodes }) => {
    const id = await submit();
    await sql`UPDATE runs SET started=started-181000 WHERE id=${id}`;
    const lease = await store.claim(id);
    if (!lease) throw new Error("Missing lease");
    expect(await store.dispatch(lease, nodes)).toBeUndefined();
    expect(await store.getRun(localPrincipal, id)).toMatchObject({
      status: "FAILED",
      failure: "unavailable",
      runtimeId: null,
    });
  });

  it("expires unclaimed work even when all four worker slots are occupied", async () => {
    const active = [];
    for (let i = 0; i < 4; i++) {
      const lease = await store.claim(await submit());
      if (!lease) throw Error("Missing lease");
      expect(await store.dispatch(lease, [node])).toBe(node);
      active.push(lease);
    }
    const id = await submit();
    const ids = [id, ...active.map((l) => l.id)];
    await sql`UPDATE runs SET started=started-181000 WHERE id IN ${sql(ids)}`;
    try {
      await Promise.all([store.reconcile(), store.reconcile()]);
      const expired = await store.getRun(localPrincipal, id);
      expect(expired).toMatchObject({ status: "FAILED", failure: "unavailable", runtimeId: null });
      expect(await store.eventPage(localPrincipal, id, 0)).toMatchObject([
        { type: "run.finished", run: { status: "FAILED", failure: "unavailable" } },
      ]);
      expect(await store.claim(id)).toBeUndefined();
      for (const lease of active) expect(await store.renew(lease)).toBe(true);
      if (!expired) throw Error("Missing expired run");
      const next = await store.submit(localPrincipal, expired.sessionId, "next", randomUUID());
      if (!next || typeof next === "string") throw Error("Session still blocked");
      await store.cancelRun(localPrincipal, next.data.id);
    } finally {
      for (const runId of ids) await store.cancelRun(localPrincipal, runId);
    }
  });

  it("settles an overdue claim exactly once when dispatch races reconciliation", async () => {
    const id = await submit();
    const lease = await store.claim(id);
    if (!lease) throw Error("Missing lease");
    await sql`UPDATE runs SET started=started-181000 WHERE id=${id}`;
    const [selected] = await Promise.all([store.dispatch(lease, [node]), store.reconcile()]);
    expect(selected).toBeUndefined();
    expect(await store.eventPage(localPrincipal, id, 0)).toMatchObject([
      { type: "run.finished", run: { status: "FAILED", failure: "unavailable" } },
    ]);
  });

  it("keeps the fence for slower probes when a fast node loses its last slot", async () => {
    const fast = {
      ...node,
      runtimeId: randomUUID(),
      capacity: 1,
      workspaceState: "ready" as const,
    };
    const a = await store.claim(await submit());
    const b = await store.claim(await submit());
    if (!a || !b) throw Error("Missing lease");
    expect(a.queueAgeMs).toBeGreaterThanOrEqual(0);
    expect(await store.dispatch(a, [fast])).toEqual(fast);
    expect(await store.dispatch(b, [fast], true)).toBeUndefined();
    const slow = { ...fast, runtimeId: randomUUID() };
    expect(await store.dispatch(b, [fast, slow])).toEqual(slow);
    expect(await store.dispatch(b, [fast, slow])).toBeUndefined();
    await store.finish(a, "INTERRUPTED");
    await store.finish(b, "INTERRUPTED");
  });

  it("admits a queued run before expiry and never applies the queue deadline after dispatch", async () => {
    const id = await submit();
    const full = { ...node, active: node.capacity };
    const first = await store.claim(id);
    if (!first) throw new Error("Missing lease");
    expect(await store.dispatch(first, [full])).toBeUndefined();
    await expire(id);
    await sql`UPDATE runs SET started=started-160000 WHERE id=${id}`;
    const next = await store.claim(id);
    if (!next) throw new Error("Missing replacement lease");
    expect(
      await Promise.all([store.dispatch(first, [node]), store.dispatch(next, [node])]),
    ).toEqual([undefined, node]);
    await sql`UPDATE runs SET started=started-30000 WHERE id=${id}`;
    expect(await store.dispatch(next, [full])).toBeUndefined();
    expect(await store.renew(next)).toBe(true);
    await store.finish(next, "INTERRUPTED");
  });

  it("does not replace cancellation with a queue failure", async () => {
    const id = await submit();
    const lease = await store.claim(id);
    if (!lease) throw new Error("Missing lease");
    await sql`UPDATE runs SET started=started-181000 WHERE id=${id}`;
    await store.cancelRun(localPrincipal, id);
    await store.reconcile();
    expect(await store.dispatch(lease, [{ ...node, active: node.capacity }])).toBeUndefined();
    expect((await store.getRun(localPrincipal, id))?.status).toBe("CANCELLED");
  });

  it("rolls back the event together with its Run update", async () => {
    const id = await submit();
    await expect(
      sql.begin(async (tx) => {
        await tx`UPDATE runs SET answer='rolled back',sequence=sequence+1 WHERE id=${id}`;
        throw new Error("Rollback");
      }),
    ).rejects.toThrow("Rollback");
    expect(await store.eventPage(localPrincipal, id, 0)).toEqual([]);
    expect(await store.getRun(localPrincipal, id)).toMatchObject({ sequence: 0, answer: "" });
    await store.cancelRun(localPrincipal, id);
  });
});
