import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import postgres from "postgres";
import { expect, it, vi } from "vitest";
import { executionProtocol, sandboxRequest } from "../../packages/protocol/src/internal.ts";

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
    const info = {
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
    const runtimeId = randomUUID();
    const actions: string[] = [];
    const ids: (string | undefined)[] = [];
    let unblock = () => {};
    const held = new Promise<void>((done) => {
      unblock = done;
    });
    let offline = false;
    let noNode = false;
    let wrongState = false;
    let lost = false;
    const server = createServer(async (req, res) => {
      if (req.headers.authorization !== `Bearer ${token}`) return res.writeHead(403).end();
      if (req.url === "/capabilities" && noNode) return res.writeHead(503).end();
      if (req.url === "/capabilities")
        return res.end(
          JSON.stringify({ target, executionProtocol, runtimeId, capacity: 4, active: 0 }),
        );
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw);
      if (req.url === "/execute") {
        ids.push(body.sandboxId);
        return res.end(
          JSON.stringify({ type: "sandbox", sandbox: info }) +
            "\n" +
            JSON.stringify({ type: "error", reason: "model" }) +
            "\n",
        );
      }
      if (req.url !== "/sandbox") return res.writeHead(404).end();
      const { action } = sandboxRequest.parse(body);
      actions.push(action);
      if (offline) return res.writeHead(503).end();
      if (lost) return res.destroy();
      if (wrongState) return res.end(JSON.stringify({ ...info, state }));
      if (action === "pause") {
        await held;
        state = "paused";
      }
      if (action === "resume") state = "running";
      if (action === "destroy") state = "released";
      return res.end(JSON.stringify({ ...info, state }));
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw Error("No test server");
    vi.stubEnv("DATABASE_URL", database);
    vi.stubEnv("NAVI_USERS", JSON.stringify(users));
    vi.stubEnv("AGENT_TOKEN", token);
    vi.stubEnv("AGENT_URLS", `http://127.0.0.1:${address.port}`);
    vi.stubEnv("LOG_LEVEL", "silent");
    const { app } = await import("../../apps/control-plane/src/http/app.ts");
    const store = await import("../../apps/control-plane/src/infrastructure/postgres/store.ts");
    const { recordSandbox, reserveSandbox, confirmSandbox, readSandbox, reserveTerminal } =
      await import("../../apps/control-plane/src/infrastructure/postgres/sandbox.ts");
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
    const submit = () => store.submit(users[0], session.id, "test", randomUUID());
    async function start() {
      const result = await submit();
      if (!result || typeof result === "string") throw Error("Not submitted");
      const lease = await store.claim(result.data.id);
      if (!lease) throw Error("Not claimed");
      return lease;
    }
    async function age(seconds: number) {
      await sql`UPDATE sessions SET sandbox_due=now()-interval '1 second',
   sandbox=jsonb_set(sandbox,'{lastUsedAt}',to_jsonb((extract(epoch FROM now())-${seconds}::int)*1000))
   WHERE id=${session.id}`;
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
      for (const i of [1, 2]) {
        expect((await call(undefined, i)).statusCode).toBe(404);
        expect((await call("destroy", i)).statusCode).toBe(404);
      }
      expect((await call("destroy", 0, "stale")).statusCode).toBe(409);
      expect(actions).toEqual([]);
      const initial = (await call()).json();
      expect(initial).toMatchObject({ id: info.id, state: "running", busy: false });
      expect(initial.estimatedCny).toBeCloseTo(0.312, 2);
      const snapshot = await readSandbox(users[0], session.id);
      if (!snapshot?.saved) throw Error("Missing current binding");
      const pause = call("pause").then((r) => r);
      await vi.waitFor(() => expect(actions.at(-1)).toBe("pause"));
      expect(await submit()).toBe("SESSION_BUSY");
      expect((await call("destroy")).statusCode).toBe(409);
      unblock();
      const paused = (await pause).json();
      expect(paused).toMatchObject({ state: "paused", lastUsedAt: initial.lastUsedAt });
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
      const protectedSession = async () => {
        expect(await submit()).toBe("SESSION_BUSY");
        expect(await reserveTerminal(users[0], session.id)).toBe(409);
        expect((await call()).json()).toMatchObject({ state: "unknown", busy: true });
      };
      const review = async () => {
        await sql`UPDATE sessions SET sandbox_due=now()-interval '1 second' WHERE id=${session.id}`;
        await Promise.all([sweepSandboxes(), sweepSandboxes()]);
      };
      noNode = true;
      expect((await call("pause")).statusCode).toBe(503);
      expect((await readSandbox(users[0], session.id))?.busy).toBe(false);
      noNode = false;
      offline = true;
      expect((await call()).json().state).toBe("unknown");
      expect((await call("pause")).statusCode).toBe(503);
      offline = false;
      await protectedSession();
      const mutations = actions.filter((a) => a !== "inspect");
      await review();
      await protectedSession();
      expect(actions.at(-1)).toBe("inspect");
      state = "paused"; // the provider completed its earlier request after the 503
      await review();
      expect(actions.filter((a) => a !== "inspect")).toEqual(mutations);
      expect((await call()).json()).toMatchObject({ state: "paused", busy: false });
      wrongState = true;
      expect((await call("resume")).statusCode).toBe(503);
      wrongState = false;
      await protectedSession();
      state = "running";
      await review();
      expect((await call()).json()).toMatchObject({ state: "running", busy: false });
      await age(1900);
      await Promise.all([sweepSandboxes(), sweepSandboxes()]);
      expect(actions.at(-1)).toBe("pause");
      expect((await call()).json().state).toBe("paused");
      await age(7201);
      lost = true;
      await Promise.all([sweepSandboxes(), sweepSandboxes()]);
      lost = false;
      await protectedSession();
      await review();
      await protectedSession();
      state = "released";
      await review();
      expect(actions.filter((a) => a === "destroy")).toHaveLength(1);
      expect((await call()).json().state).toBe("released");
      expect(await reserveSandbox(session.id)).toBe(404);
      const last = await start();
      expect((await store.loadInput(last))?.sandboxId).toBeUndefined();
      await store.finish(last, "INTERRUPTED");
    } finally {
      unblock();
      server.close();
      await app.close();
      await store.closeStore();
      await sql.end();
      vi.unstubAllEnvs();
    }
  },
  15000,
);
