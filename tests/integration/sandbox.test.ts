import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import postgres from "postgres";
import { expect, it, vi } from "vitest";
import {
  executionProtocol,
  sandboxRequest,
  volumeImport,
  volumeLookup,
} from "../../packages/protocol/src/internal.ts";

it.skipIf(!process.env.NAVI_TEST_DATABASE_URL)(
  "binds sandbox events to the lease and owner and serializes lifecycle transitions with run admission",
  async () => {
    const database = process.env.NAVI_TEST_DATABASE_URL;
    if (!database) throw Error("Missing test database");
    const sql = postgres(database);
    const token = randomUUID();
    const tenantId = randomUUID();
    const users = [
      { tenantId, ownerId: "owner" },
      { tenantId, ownerId: "other" },
      { tenantId: randomUUID(), ownerId: "owner" },
    ].map((actor, i) => ({ ...actor, username: `sandbox${i}`, password: randomUUID() }));
    const sandboxScope = "c".repeat(64);
    let advertisedScope = sandboxScope;
    let retired = false;
    const info = {
      sandboxScope,
      id: `sbx-${randomUUID()}`,
      state: "running" as const,
      cpu: 2,
      memoryMB: 4096,
      startedAt: Date.now() - 3600000,
      idleSeconds: 1800,
      retentionSeconds: 7200,
    };
    let state = "running";
    const target = {
      model: "cloud",
      sandbox: true,
      ref: "a".repeat(64),
      cloud: { allowInternet: false },
    };
    const volumeTarget = {
      ...target,
      cloud: { allowInternet: false, storage: "agenticfs" as const, workRoot: "volume" as const },
    };
    let volumeOnline = false;
    const runtimeId = randomUUID();
    const actions: string[] = [];
    const ids: (string | undefined)[] = [];
    let unblock = () => {};
    const held = new Promise<void>((done) => {
      unblock = done;
    });
    let rejection = "";
    let offline = false;
    let noNode = false;
    let disconnect = false;
    let wrongState = false;
    const readerToken = randomUUID();
    const reads: string[] = [];
    const server = createServer(async (req, res) => {
      const reader = req.headers.authorization === `Bearer ${readerToken}` && req.url === "/volume";
      if (!reader && req.headers.authorization !== `Bearer ${token}`)
        return res.writeHead(403).end();
      if (noNode && !reader) return res.writeHead(503).end();
      if (req.url === "/workspace/probe")
        return res.end(JSON.stringify({ runtimeId, state: "ready" }));
      if (req.url === "/capabilities")
        return res.end(
          JSON.stringify({
            target: retired ? null : volumeOnline ? volumeTarget : target,
            sandboxScope: advertisedScope,
            storageScope: advertisedScope,
            executionProtocol,
            runtimeId,
            capacity: 4,
            active: 0,
          }),
        );
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw);
      if (req.url === "/volume/import") {
        const { file } = volumeImport.parse(body);
        return res.end(JSON.stringify(file.name === "notes.txt" ? "conflict" : "imported"));
      }
      if (req.url === "/volume") {
        const lookup = volumeLookup.parse(body);
        if (reader) reads.push(lookup.sessionId);
        if (lookup.id !== info.id || lookup.sandboxScope !== sandboxScope)
          return res.writeHead(403).end();
        const revision = "b".repeat(64);
        return res.end(
          JSON.stringify(
            lookup.path
              ? { state: "file", revision, content: "aGk=" }
              : {
                  state: "list",
                  revision,
                  entries: [{ path: "notes.txt", bytes: 2, text: true, kind: "file" }],
                  skipped: 0,
                },
          ),
        );
      }
      if (req.url === "/mount-permit")
        return res.writeHead(body.runtimeId === runtimeId ? 204 : 409).end();
      if (req.url === "/execute") {
        if (body.sandboxId && body.sandboxScope !== sandboxScope) return res.writeHead(403).end();
        ids.push(body.sandboxId);
        if (rejection) {
          const receipt = {
            type: "not_started",
            reason: "draining",
            runId: body.runId,
            runtimeId,
            dispatchId: req.headers["x-navi-dispatch-id"],
          };
          if (rejection === "stale") receipt.dispatchId = randomUUID();
          if (rejection === "runtime") receipt.runtimeId = randomUUID();
          if (rejection === "other") receipt.runId = randomUUID();
          return res
            .writeHead(rejection === "status" ? 429 : 503, { "Content-Type": "application/json" })
            .end(rejection === "bare" ? "" : JSON.stringify(receipt));
        }
        if (body.target?.cloud?.storage)
          res.write(`${JSON.stringify({ type: "mount.request", id: randomUUID() })}\n`);
        return res.end(
          JSON.stringify({ type: "sandbox", sandbox: info }) +
            "\n" +
            JSON.stringify({ type: "delta", text: "done" }) +
            "\n" +
            JSON.stringify({
              type: "done",
              publication: { workspaceVersion: randomUUID(), harnessState: null },
            }) +
            "\n",
        );
      }
      if (req.url !== "/sandbox") return res.writeHead(404).end();
      const request = sandboxRequest.parse(body);
      const { action } = request;
      if (retired && request.sandboxScope !== sandboxScope) return res.writeHead(403).end();
      actions.push(action);
      if (wrongState) return res.end(JSON.stringify({ ...info, state }));
      if (disconnect) return req.socket.destroy();
      if (offline) return res.writeHead(503).end();
      if (action === "pause") {
        await held;
        state = "paused";
      }
      if (action === "resume") state = "running";
      if (action === "destroy") state = "released";
      return res.end(JSON.stringify({ ...info, state, retentionSeconds: retired ? 86400 : 7200 }));
    });
    const otherRuntime = randomUUID();
    let otherOnline = false;
    const foreignCalls: string[] = [];
    const other = createServer((req, res) => {
      if (!otherOnline) return res.writeHead(503).end();
      if (req.url === "/capabilities")
        return res.end(
          JSON.stringify({
            target,
            sandboxScope: "e".repeat(64),
            executionProtocol,
            runtimeId: otherRuntime,
            capacity: 4,
            active: 0,
          }),
        );
      foreignCalls.push(req.url ?? "");
      res.writeHead(404).end();
    });
    other.listen(0, "127.0.0.1");
    await once(other, "listening");
    const foreign = other.address();
    if (!foreign || typeof foreign === "string") throw Error("No secondary node");
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw Error("No test server");
    vi.stubEnv("NAVI_VOLUME_URL", `http://127.0.0.1:${address.port}`);
    vi.stubEnv("NAVI_WORKSPACE_TOKEN", readerToken);
    vi.stubEnv("DATABASE_URL", database);
    vi.stubEnv("NAVI_USERS", JSON.stringify(users));
    vi.stubEnv("AGENT_TOKEN", token);
    vi.stubEnv("AGENT_URLS", `http://127.0.0.1:${address.port},http://127.0.0.1:${foreign.port}`);
    vi.stubEnv("LOG_LEVEL", "silent");
    const { app } = await import("../../apps/control-plane/src/http/app.ts");
    const store = await import("../../apps/control-plane/src/storage.ts");
    const {
      dueSandboxes,
      recordSandbox,
      reserveSandbox,
      reserveTerminal,
      confirmSandbox,
      readSandbox,
    } = await import("../../apps/control-plane/src/infrastructure/postgres/sandbox.ts");
    const { sweepSandboxes } = await import(
      "../../apps/control-plane/src/modules/sandboxes/lifecycle.ts"
    );
    const { execute } = await import("../../apps/control-plane/src/modules/runs/execute.ts");
    const session = await store.createSession(users[0], target);
    function call(action?: string, i = 0, id: string = info.id) {
      const user = users[i];
      const authorization = `Basic ${Buffer.from(`${user.username}:${user.password}`).toString("base64")}`;
      return app.inject({
        url: `/v1/sessions/${session.id}/sandbox`,
        method: action ? "POST" : "GET",
        headers: { authorization },
        payload: action ? { action, id } : undefined,
      });
    }
    async function inventory(i = 0) {
      const user = users[i];
      const res = await app.inject({
        url: "/v1/dashboard",
        headers: {
          authorization: `Basic ${Buffer.from(`${user.username}:${user.password}`).toString("base64")}`,
        },
      });
      expect(res.statusCode).toBe(200);
      expect(res.body).not.toContain(sandboxScope);
      return res.json().sandboxes;
    }
    const submit = () => store.submit(users[0], session.id, "test", randomUUID());
    async function start() {
      const result = await submit();
      if (!result || typeof result === "string") throw Error("Not submitted");
      const lease = await store.claim(result.data.id);
      if (!lease) throw Error("Not claimed");
      return lease;
    }
    async function age(seconds: number, id = session.id) {
      await sql`UPDATE sessions SET sandbox_due=now()-interval '1 second',
   sandbox=jsonb_set(sandbox,'{lastUsedAt}',to_jsonb((extract(epoch FROM now())-${seconds}::int)*1000))
   WHERE id=${id}`;
    }
    try {
      expect((await call()).json()).toMatchObject({
        state: "empty",
        busy: false,
        idleSeconds: 1800,
        retentionSeconds: 7200,
      });
      const lease = await start();
      expect((await call()).json().busy).toBe(true);
      await execute(lease, app.log);
      expect(await recordSandbox(lease, { ...info, id: "other" })).toBe(false);
      expect(ids).toEqual([undefined]);
      expect(await inventory()).toMatchObject({
        running: 1,
        paused: 0,
        total: 1,
        uncertain: 0,
        items: [
          {
            id: info.id,
            sessionId: session.id,
            scoped: true,
            dueAt: expect.any(Number),
            busy: false,
          },
        ],
      });
      expect(await inventory(1)).toMatchObject({ total: 0, items: [] });
      expect(await inventory(2)).toMatchObject({ total: 0, items: [] });
      for (const i of [1, 2]) {
        expect((await call(undefined, i)).statusCode).toBe(404);
        expect((await call("destroy", i)).statusCode).toBe(404);
      }
      expect((await call("destroy", 0, "stale")).statusCode).toBe(409);
      expect(actions).toEqual([]);
      // An unscoped legacy row needs an exact match before it can be upgraded.
      await sql`UPDATE sessions SET sandbox=sandbox-'sandboxScope' WHERE id=${session.id}`;
      expect(await inventory()).toMatchObject({ uncertain: 1, items: [{ scoped: false }] });
      state = "released";
      expect((await call()).json().state).toBe("unknown");
      expect((await readSandbox(users[0], session.id))?.saved?.state).toBe("running");
      expect((await call("destroy")).statusCode).toBe(503);
      expect(actions.splice(0)).toEqual(["inspect"]);
      state = "running";
      retired = true;
      expect((await call()).json().state).toBe("unknown");
      expect(actions).toEqual([]);
      retired = false;
      const initial = (await call()).json();
      expect((await readSandbox(users[0], session.id))?.saved?.sandboxScope).toBe(sandboxScope);
      expect(initial).toMatchObject({ id: info.id, state: "running", busy: false });
      expect(initial.estimatedCny).toBeCloseTo(0.312, 2);
      const snapshot = await readSandbox(users[0], session.id);
      if (!snapshot?.saved) throw Error("Missing current binding");
      expect(
        await confirmSandbox(
          session.id,
          snapshot.saved,
          { ...info, sandboxScope: "e".repeat(64), state: "released" },
          false,
        ),
      ).toBeUndefined();
      const pause = call("pause").then((r) => r);
      await vi.waitFor(() => expect(actions.at(-1)).toBe("pause"));
      expect(await inventory()).toMatchObject({
        items: [{ busy: true, pending: "pause", uncertain: false }],
      });
      expect(await submit()).toBe("SESSION_BUSY");
      expect((await call("destroy")).statusCode).toBe(409);
      unblock();
      const paused = (await pause).json();
      expect(paused).toMatchObject({ state: "paused", lastUsedAt: initial.lastUsedAt });
      expect(await inventory()).toMatchObject({ paused: 1, running: 0 });
      expect(await confirmSandbox(session.id, snapshot.saved, info, false)).toBeUndefined();
      expect((await call()).json().activeMs).toBe(paused.activeMs);
      expect((await call("pause")).statusCode).toBe(409);
      expect((await call("resume")).json().state).toBe("running");
      const reservation = await reserveSandbox(session.id, {
        actor: users[0],
        command: { id: info.id, action: "destroy" },
      });
      if (typeof reservation === "number") throw Error("Missing reservation");
      await sql`UPDATE sessions SET sandbox_until=now()-interval '1 second' WHERE id=${session.id}`;
      const resumed = await start();
      expect(
        await confirmSandbox(
          session.id,
          reservation.saved,
          { ...info, state: "released" },
          false,
          reservation.token,
        ),
      ).toBeUndefined();
      expect((await call("destroy")).statusCode).toBe(409);
      await execute(resumed, app.log);
      expect(ids).toEqual([undefined, info.id]);
      rejection = "draining";
      const denied = await start();
      await execute(denied, app.log);
      expect((await readSandbox(users[0], session.id))?.writer).toBeNull();
      expect((await store.history(users[0], session.id))?.at(-1)).toMatchObject({
        id: denied.id,
        status: "FAILED",
        failure: "not_started",
      });
      rejection = "";
      await execute(await start(), app.log);
      expect(ids).toEqual([undefined, info.id, info.id, info.id]);
      const before = actions.length;
      noNode = true;
      expect((await call("pause")).statusCode).toBe(503);
      expect(actions).toHaveLength(before);
      expect(await readSandbox(users[0], session.id)).toMatchObject({ busy: false });
      expect((await readSandbox(users[0], session.id))?.saved?.pending).toBeUndefined();
      noNode = false;
      for (const action of ["pause", "resume", "destroy"]) {
        const count = actions.length;
        disconnect = action === "destroy";
        wrongState = action === "resume";
        offline = action === "pause";
        expect((await call(action)).statusCode).toBe(503);
        expect(await inventory()).toMatchObject({
          uncertain: 1,
          items: [{ busy: false, pending: action }],
        });
        expect(actions.slice(count)).toEqual([action]);
        expect((await call()).json()).toMatchObject({ state: "unknown", unconfirmed: true });
        offline = false;
        disconnect = false;
        wrongState = false;
        await sql`UPDATE sessions SET sandbox_until=now()-interval '1 second' WHERE id=${session.id}`;
        expect(await submit()).toBe("SANDBOX_UNCONFIRMED");
        expect(await reserveTerminal(users[0], session.id)).toBe(409);
        expect((await call(action === "resume" ? "resume" : "pause")).statusCode).toBe(409);
        await age(7201);
        await Promise.all([sweepSandboxes(), sweepSandboxes()]);
        expect((await call()).json()).toMatchObject({ state: "unknown", unconfirmed: true });
        expect(await submit()).toBe("SANDBOX_UNCONFIRMED");
        state = action === "pause" ? "paused" : action === "resume" ? "running" : "released";
        await age(7201);
        await Promise.all([sweepSandboxes(), sweepSandboxes()]);
        expect((await readSandbox(users[0], session.id))?.saved?.pending).toBeUndefined();
        expect((await call()).json()).toMatchObject({ state, unconfirmed: false });
        expect(actions.slice(count + 1).every((value) => value === "inspect")).toBe(true);
      }
      state = "running";
      await execute(await start(), app.log);
      const priorActions = actions.length;
      const { candidatesFor, agentCapabilities } = await import(
        "../../apps/control-plane/src/modules/scheduling/registry.ts"
      );
      expect(await agentCapabilities()).not.toHaveProperty("sandboxScope");
      expect((await readSandbox(users[0], session.id))?.saved?.sandboxScope).toBe(sandboxScope);
      // Only a node with the same target but a different cloud account is online.
      noNode = true;
      otherOnline = true;
      const waiting = await start();
      await execute(waiting, app.log);
      expect(foreignCalls).toEqual([]);
      expect((await readSandbox(users[0], session.id))?.saved).toMatchObject({
        id: info.id,
        sandboxScope,
      });
      expect((await store.getRun(users[0], waiting.id))?.status).toBe("RUNNING");
      noNode = false;
      await sql`UPDATE runs SET lease_until=now()-interval '1 second' WHERE id=${waiting.id}`;
      const retry = await store.claim(waiting.id);
      if (!retry) throw Error("Missing queued run");
      await execute(retry, app.log);
      expect((await store.getRun(users[0], waiting.id))?.status).toBe("SUCCEEDED");
      expect(ids.at(-1)).toBe(info.id);
      expect(foreignCalls).toEqual([]);
      otherOnline = false;
      // Even an identical target cannot authorize another provider account.
      advertisedScope = "d".repeat(64);
      expect((await call()).json().state).toBe("unknown");
      expect((await call("destroy")).statusCode).toBe(503);
      advertisedScope = sandboxScope;
      retired = true;
      expect(await candidatesFor(target)).toEqual([]);
      for (const i of [1, 2]) expect((await call("destroy", i)).statusCode).toBe(404);
      expect(actions).toHaveLength(priorActions);
      const inspected = (await call()).json();
      expect(inspected).toMatchObject({ state: "running", retentionSeconds: 7200 });
      expect(inspected).not.toHaveProperty("sandboxScope");
      const ws = (await store.getWorkspace(users[0], session.id))?.workspace;
      if (!ws) throw Error("missing workspace");
      const switchChat = () =>
        store.changeWorkspace(users[0], ws.id, "sessions", {
          fromSessionId: session.id,
          requestId: randomUUID(),
        });
      const bindingState = async (id: string) =>
        (await sql`SELECT sandbox,sandbox_due::text AS due FROM sessions WHERE id=${id}`)[0];
      const beforeSwitch = await bindingState(session.id);
      const priorCount = actions.length;
      const running = await switchChat();
      if (!running || typeof running === "string" || !("id" in running))
        throw Error("missing running conversation");
      expect(await bindingState(running.id)).toEqual(beforeSwitch);
      expect(await bindingState(session.id)).toEqual({ sandbox: null, due: null });
      expect(await readSandbox(users[0], running.id)).toMatchObject({
        workspaceKey: session.id,
        saved: { id: info.id, state: "running" },
      });
      expect(actions).toHaveLength(priorCount);
      const continued = await store.submit(users[0], running.id, "continue", randomUUID());
      if (!continued || typeof continued === "string") throw Error("Not submitted");
      const nextLease = await store.claim(continued.data.id);
      if (!nextLease) throw Error("Not claimed");
      expect(await store.loadInput(nextLease)).toMatchObject({
        sessionId: running.id,
        workspaceKey: session.id,
        sandboxId: info.id,
        history: { total: 0 },
      });
      await store.finish(nextLease, "INTERRUPTED");
      await age(1900, running.id);
      // A row may be locked before selection or between selection and reservation.
      await sql.begin(async (tx) => {
        await tx`SELECT id FROM sessions WHERE id=${running.id} FOR UPDATE`;
        const attempt = Promise.all([dueSandboxes(), reserveSandbox(running.id)]);
        let timer: NodeJS.Timeout | undefined;
        try {
          await expect(
            Promise.race([
              attempt,
              new Promise((resolve) => {
                timer = setTimeout(() => resolve("blocked"), 2000);
              }),
            ]),
          ).resolves.toEqual([
            expect.not.arrayContaining([expect.objectContaining({ id: running.id })]),
            404,
          ]);
        } finally {
          clearTimeout(timer);
        }
      });
      expect(actions).toHaveLength(priorCount);
      await Promise.all([sweepSandboxes(), sweepSandboxes()]);
      expect(actions.slice(priorCount)).toEqual(["pause"]);
      const pausedBinding = await bindingState(running.id);
      expect(pausedBinding.sandbox.state).toBe("paused");
      expect(
        await store.changeWorkspace(users[0], ws.id, "sessions", {
          requestId: randomUUID(),
          fromSessionId: running.id,
          sessionId: session.id,
        }),
      ).toMatchObject({ id: session.id });
      expect(await bindingState(session.id)).toEqual(pausedBinding);
      expect(await bindingState(running.id)).toEqual({ sandbox: null, due: null });
      expect(actions.slice(priorCount)).toEqual(["pause"]);
      expect((await call()).json().state).toBe("paused");
      expect((await call("resume")).statusCode).toBe(503);
      expect(actions.slice(priorActions)).not.toContain("resume");
      await age(7201);
      await Promise.all([sweepSandboxes(), sweepSandboxes()]);
      expect(actions.slice(priorActions).filter((a) => a === "destroy")).toHaveLength(1);
      expect((await call()).json().state).toBe("released");
      expect(await reserveSandbox(session.id)).toBe(404);
      expect(await inventory()).toMatchObject({ total: 0, items: [] });
      const fresh = await switchChat();
      if (!fresh || typeof fresh === "string" || !("id" in fresh))
        throw Error("missing new conversation");
      expect(await readSandbox(users[0], fresh.id)).toMatchObject({
        workspaceKey: session.id,
        saved: { state: "released" },
      });
      expect(
        await store.changeWorkspace(users[0], ws.id, "sessions", {
          requestId: randomUUID(),
          fromSessionId: fresh.id,
          sessionId: session.id,
        }),
      ).toMatchObject({ id: session.id });
      retired = false;
      const last = await start();
      expect((await store.loadInput(last))?.sandboxId).toBeUndefined();
      await store.finish(last, "INTERRUPTED");
      const node = {
        storageScope: sandboxScope,
        sandboxScope,
        runtimeId,
        endpoint: "http://localhost",
        capacity: 4,
        active: 0,
        target,
      };
      for (const failure of ["cancel", "loss", "error"]) {
        state = "running";
        // Publish a healthy guest, then dispatch a second writer without waiting
        // for the first tool event. Cancellation can precede that event.
        const healthy = await start();
        await execute(healthy, app.log);
        const key = randomUUID();
        const result = await store.submit(users[0], session.id, "test", key);
        if (!result || typeof result === "string") throw Error("missing receipt");
        const writer = await store.claim(result.data.id);
        if (!writer) throw Error("missing writer");
        expect((await store.loadInput(writer))?.sandboxId).toBe(info.id);
        expect(await store.dispatch(writer, [node])).toBe(node);
        expect(await recordSandbox(writer, { ...info, id: "wrong-id" })).toBe(false);
        expect(await recordSandbox(writer, { ...info, sandboxScope: "d".repeat(64) })).toBe(false);
        expect(await submit()).toBe("SESSION_BUSY");
        expect(await store.rejectDispatch(writer, randomUUID())).toBe(false);
        expect(await store.rejectDispatch({ ...writer, fence: "0" }, runtimeId)).toBe(false);
        if (failure === "cancel") await store.cancelRun(users[0], writer.id);
        else if (failure === "loss") {
          await sql`UPDATE runs SET lease_until=now()-interval '1 second' WHERE id=${writer.id}`;
          await store.reconcile();
        } else await store.finish(writer, "FAILED");
        expect(await store.rejectDispatch(writer, runtimeId)).toBe(false);
        expect(await store.submit(users[0], session.id, "test", key)).toMatchObject({
          data: { id: writer.id },
        });
        expect(await submit()).toBe("SANDBOX_UNCONFIRMED");
        expect(await inventory()).toMatchObject({
          items: expect.arrayContaining([
            expect.objectContaining({ writer: true, uncertain: true }),
          ]),
        });
        expect((await call()).json()).toMatchObject({ unconfirmed: true });
        expect((await call("pause")).statusCode).toBe(200);
        expect((await call("resume")).statusCode).toBe(409);
        expect(await submit()).toBe("SANDBOX_UNCONFIRMED");
        expect((await call("destroy")).json()).toMatchObject({
          state: "released",
          unconfirmed: false,
        });
        const clean = await start();
        expect((await store.loadInput(clean))?.sandboxId).toBeUndefined();
        await store.finish(clean, "INTERRUPTED");
      }
      for (const fault of ["bare", "stale", "other", "runtime", "status"]) {
        state = "running";
        await execute(await start(), app.log);
        rejection = fault;
        const count = ids.length;
        await execute(await start(), app.log);
        expect(ids).toHaveLength(count + 1);
        expect(await submit()).toBe("SANDBOX_UNCONFIRMED");
        expect((await call("destroy")).json().state).toBe("released");
        rejection = "";
      }
      // A new instance may mount the same persistent files before its ID reaches us.
      const mounted = await store.createSession(users[0], {
        ...target,
        cloud: { allowInternet: false, storage: "agenticfs" },
      });
      for (const reason of ["parse", "model", "cancel", "lost"]) {
        const submitted = await store.submit(users[0], mounted.id, reason, randomUUID());
        if (!submitted || typeof submitted === "string") throw Error("stuck before mount");
        const lease = await store.claim(submitted.data.id);
        if (!lease) throw Error("missing lease");
        expect(await store.dispatch(lease, [node])).toBe(node);
        if (reason === "cancel") await store.cancelRun(users[0], lease.id);
        else if (reason === "lost") {
          await sql`UPDATE runs SET lease_until=now()-interval '1 second' WHERE id=${lease.id}`;
          await store.reconcile();
        } else await store.finish(lease, "FAILED", reason);
        expect(await store.authorizeMount(lease, runtimeId, sandboxScope)).toBe(false);
      }
      const first = await store.submit(users[0], mounted.id, "test", randomUUID());
      if (!first || typeof first === "string") throw Error("missing mounted session");
      const writer = await store.claim(first.data.id);
      if (!writer) throw Error("missing mount writer");
      expect(await store.dispatch(writer, [node])).toBe(node);
      expect(await store.authorizeMount(writer, randomUUID(), sandboxScope)).toBe(false);
      expect(await store.authorizeMount({ ...writer, fence: "0" }, runtimeId, sandboxScope)).toBe(
        false,
      );
      expect(await store.authorizeMount(writer, runtimeId, "f".repeat(64))).toBe(false);
      await sql`UPDATE workspaces SET owner_id='other' WHERE session_id=${mounted.id}`;
      expect(await store.authorizeMount(writer, runtimeId, sandboxScope)).toBe(false);
      await sql`UPDATE workspaces SET owner_id=${users[0].ownerId} WHERE session_id=${mounted.id}`;
      await sql`UPDATE runs SET lease_until=now()-interval '1 second' WHERE id=${writer.id}`;
      expect(await store.authorizeMount(writer, runtimeId, sandboxScope)).toBe(false);
      await sql`UPDATE runs SET lease_until=now()+interval '15 seconds' WHERE id=${writer.id}`;
      expect(await store.authorizeMount(writer, runtimeId, sandboxScope)).toBe(true);
      expect(await store.authorizeMount(writer, runtimeId, sandboxScope)).toBe(false);
      await store.cancelRun(users[0], writer.id);
      const afterLostMount = await inventory();
      expect(afterLostMount.items).toContainEqual(
        expect.objectContaining({ sessionId: mounted.id, id: null, writer: true, uncertain: true }),
      );
      expect(JSON.stringify(afterLostMount)).not.toContain(writer.id);
      expect(await store.submit(users[0], mounted.id, "next", randomUUID())).toBe(
        "SANDBOX_UNCONFIRMED",
      );

      volumeOnline = true;
      state = "running";
      const live = await store.createSession(users[0], volumeTarget);
      const submitted = await store.submit(users[0], live.id, "test", randomUUID());
      if (!submitted || typeof submitted === "string") throw Error("missing session");
      const run = await store.claim(submitted.data.id);
      if (!run) throw Error("missing claim");
      await execute(run, app.log);
      const volume = (i: number, query = "") =>
        app.inject({
          method: "GET",
          url: `/v1/sessions/${live.id}/workspace${query ? "/file" : ""}${query}`,
          headers: {
            authorization: `Basic ${Buffer.from(`${users[i].username}:${users[i].password}`).toString("base64")}`,
          },
        });
      for (const i of [1, 2]) expect((await volume(i)).statusCode).toBe(404);
      const listing = await volume(0);
      expect(listing.statusCode).toBe(200);
      expect(listing.json().volumeState).toBe("live");
      const { importVolume } = await import("../../apps/control-plane/src/http/volume.ts");
      const copy = (name: string) =>
        importVolume(users[0], live.id, listing.json().version, { name, content: "hello" });
      expect(await copy("notes.txt")).toBe("conflict");
      expect(await copy("new.txt")).toBe("imported");
      expect(listing.json().entries[0].path).toBe("notes.txt");
      expect((await volume(0, `?path=notes.txt&version=${listing.json().version}`)).body).toBe(
        "hi",
      );
      expect((await volume(0, `?path=notes.txt&version=${"a".repeat(64)}`)).statusCode).toBe(409);
      const beforeReads = actions.length;
      noNode = true;
      for (const status of ["paused", "released"]) {
        await sql`UPDATE sessions SET sandbox=jsonb_set(sandbox,'{state}',to_jsonb(${status}::text)) WHERE id=${live.id}`;
        for (const i of [1, 2]) expect((await volume(i)).statusCode).toBe(404);
        const offline = (await volume(0)).json();
        expect(offline.volumeState).toBe("mounted");
        expect(offline.version).not.toBe(listing.json().version);
        expect(
          (await volume(0, `?path=notes.txt&version=${listing.json().version}`)).statusCode,
        ).toBe(409);
        expect((await volume(0, `?path=notes.txt&version=${offline.version}`)).body).toBe("hi");
        expect((await readSandbox(users[0], live.id))?.saved?.state).toBe(status);
      }
      expect(reads).toEqual(Array(6).fill(live.id));
      expect(actions).toHaveLength(beforeReads);
      // A released guest no longer pins compute, but must still pin storage.
      const storage = "d".repeat(64);
      const rotated = {
        ...node,
        target: volumeTarget,
        runtimeId: randomUUID(),
        sandboxScope: "e".repeat(64),
        storageScope: storage,
      };
      const startVolume = async () => {
        const r = await store.submit(users[0], live.id, "next", randomUUID());
        if (!r || typeof r === "string") throw Error("missing volume run");
        const l = await store.claim(r.data.id);
        if (!l) throw Error("missing volume lease");
        return l;
      };
      const deniedVolume = await startVolume();
      expect(await store.dispatch(deniedVolume, [rotated])).toBeUndefined();
      await store.cancelRun(users[0], deniedVolume.id);
      const adopt = await startVolume();
      const original = { ...node, target: volumeTarget, storageScope: storage };
      expect(await store.dispatch(adopt, [rotated, original])).toBe(original);
      await store.finish(adopt, "FAILED", "parse");
      expect((await readSandbox(users[0], live.id))?.storageScope).toBe(storage);
      const retryVolume = await startVolume();
      expect(
        await store.dispatch(retryVolume, [{ ...original, storageScope: "f".repeat(64) }, rotated]),
      ).toBe(rotated);
      await store.cancelRun(users[0], retryVolume.id);
      await sql`UPDATE sessions SET sandbox=jsonb_set(sandbox,'{state}','"paused"') WHERE id=${live.id}`;
      const stillBound = await startVolume();
      expect(await store.dispatch(stillBound, [rotated])).toBeUndefined();
      await store.cancelRun(users[0], stillBound.id);
    } finally {
      unblock();
      other.close();
      server.close();
      await app.close();
      await store.closeStore();
      await sql.end();
      vi.unstubAllEnvs();
    }
  },
  15000,
);
