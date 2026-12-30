import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import postgres from "postgres";
import { expect, it, vi } from "vitest";
import WebSocket, { WebSocketServer } from "ws";
import {
  executionProtocol,
  type TerminalOpen,
  terminalOpen,
} from "../../packages/protocol/src/internal.ts";
import {
  type TerminalServer,
  terminalClient,
  terminalServer,
} from "../../packages/protocol/src/public.ts";

it.skipIf(!process.env.NAVI_TEST_DATABASE_URL)(
  "authorizes, fences and persists interactive terminal sessions, including browser disconnects",
  async () => {
    const database = process.env.NAVI_TEST_DATABASE_URL;
    if (!database) throw Error("Missing test database");
    const sql = postgres(database);
    const token = randomUUID();
    const tenantId = randomUUID();
    const users = ["owner", "other"].map((username) => ({
      username,
      tenantId,
      ownerId: username,
      password: randomUUID(),
    }));
    const owner = users[0];
    const target = {
      model: "cloud",
      sandbox: true,
      ref: "a".repeat(64),
      cloud: { allowInternet: false },
    };
    const sandboxScope = "c".repeat(64);
    let advertisedScope = sandboxScope;
    const sandbox = {
      sandboxScope,
      id: `sbx-${randomUUID()}`,
      state: "running",
      idleSeconds: 1800,
      retentionSeconds: 604800,
      lastUsedAt: Date.now(),
      observedAt: Date.now(),
      activeMs: 0,
    };
    const runtimeId = randomUUID();
    const opens: TerminalOpen[] = [];
    const input: string[] = [];
    const checkpoints: string[] = [];
    let unavailable = false;
    let failSave = false;
    let serviceCalls = 0;
    let failStop = false;
    let remote = "running";
    const previews: string[] = [];
    const actions: string[] = [];
    const server = createServer(async (req, res) => {
      if (req.url === "/sandbox" && req.headers.authorization === `Bearer ${token}`) {
        let raw = "";
        for await (const chunk of req) raw += chunk;
        const { action } = JSON.parse(raw);
        actions.push(action);
        if (action === "destroy") remote = "released";
        return res.end(
          JSON.stringify({
            id: sandbox.id,
            sandboxScope,
            state: remote,
            idleSeconds: 1800,
            retentionSeconds: 604800,
          }),
        );
      }
      if (req.url === "/preview" && req.headers.authorization === `Bearer ${token}`) {
        let raw = "";
        for await (const chunk of req) raw += chunk;
        previews.push(JSON.parse(raw).sandboxScope);
        return res.end(JSON.stringify({ state: "unavailable" }));
      }
      if (req.url === "/services" && req.headers.authorization === `Bearer ${token}`) {
        serviceCalls++;
        if (serviceCalls === 1) return res.end(JSON.stringify({ state: "stopped" }));
        return res.writeHead(502).end();
      }
      if (req.headers.authorization !== `Bearer ${token}` || req.url !== "/capabilities")
        return res.writeHead(403).end();
      res.end(
        JSON.stringify({
          target: unavailable ? { ...target, ref: "b".repeat(64) } : target,
          executionProtocol,
          sandboxScope: advertisedScope,
          runtimeId,
          capacity: 4,
          active: 0,
        }),
      );
    });
    const ws = new WebSocketServer({ server, path: "/terminal" });
    ws.on("connection", (socket, req) => {
      if (req.headers.authorization !== `Bearer ${token}`) return socket.terminate();
      socket.once("message", (data) => {
        opens.push(terminalOpen.parse(JSON.parse(data.toString())));
        socket.send(JSON.stringify({ type: "ready" }));
        socket.on("message", (data) => {
          const frame = terminalClient.parse(JSON.parse(data.toString()));
          if (frame.type === "input") {
            input.push(frame.data);
            return socket.send(
              JSON.stringify({ type: "output", data: Buffer.from(frame.data).toString("base64") }),
            );
          }
          if (frame.type === "resize") return;
          if (failStop && frame.type === "close") {
            socket.send(JSON.stringify({ type: "error", code: "TERMINAL_STOP_UNKNOWN" }));
            // A contradictory late close must not release the writer.
            socket.send(JSON.stringify({ type: "closed" }));
            return;
          }
          if (failSave)
            return socket.send(JSON.stringify({ type: "error", code: "CHECKPOINT_FAILED" }));
          const checkpoint = randomUUID();
          checkpoints.push(checkpoint);
          socket.send(JSON.stringify({ type: "checkpoint", checkpoint }));
          if (frame.type === "close") {
            socket.send(JSON.stringify({ type: "closed" }));
            socket.close();
          }
        });
      });
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const addr = server.address();
    if (!addr || typeof addr === "string") throw Error("No agent");
    vi.stubEnv("DATABASE_URL", database);
    vi.stubEnv("AGENT_TOKEN", token);
    vi.stubEnv("AGENT_URLS", `http://127.0.0.1:${addr.port}`);
    vi.stubEnv("LOG_LEVEL", "silent");
    const dir = mkdtempSync(join(tmpdir(), "terminal-auth-"));
    const accounts = join(dir, "users.json");
    const enable = (enabled: boolean) =>
      writeFileSync(accounts, JSON.stringify([{ ...owner, disabled: !enabled }, users[1]]));
    enable(true);
    vi.stubEnv("NAVI_USERS", "");
    vi.stubEnv("NAVI_USERS_FILE", accounts);
    vi.stubEnv("NAVI_PREVIEW", "1");
    vi.doMock("../../apps/control-plane/src/http/preview-gateway.ts", () => ({
      previewGateway: () => ({ gateway: { listen: async () => {}, close: async () => {} } }),
    }));
    const { app } = await import("../../apps/control-plane/src/http/app.ts");
    const store = await import("../../apps/control-plane/src/storage.ts");
    const {
      reserveSandbox,

      readSandbox,
      reserveTerminal,
      updateTerminal,
      dueSandboxes,
    } = await import("../../apps/control-plane/src/infrastructure/postgres/sandbox.ts");
    const { manageSandbox } = await import(
      "../../apps/control-plane/src/modules/sandboxes/lifecycle.ts"
    );
    const origin = await app.listen({ host: "127.0.0.1", port: 0 });
    const { id } = await store.createSession(owner, target);
    const workspaceVersion = randomUUID();
    const workCheckpoint = randomUUID();
    await sql`UPDATE sessions SET sandbox=${sql.json(sandbox)}, workspace_version=${workspaceVersion}, work_checkpoint=${workCheckpoint}, sandbox_due=now()-interval '1 minute' WHERE id=${id}`;
    const url = `${origin.replace("http:", "ws:")}/v1/sessions/${id}/terminal`;
    const authorization = (i: number) =>
      `Basic ${Buffer.from(`${users[i].username}:${users[i].password}`).toString("base64")}`;
    const connect = (i = 0, expected = sandbox.id) => {
      const socket = new WebSocket(`${url}?expected=${expected}`, {
        origin,
        headers: { authorization: authorization(i) },
      });
      const events: TerminalServer[] = [];
      socket.on("message", (data) =>
        events.push(terminalServer.parse(JSON.parse(data.toString()))),
      );
      return {
        socket,
        events,
        wait: (type: string) => vi.waitFor(() => expect(events.at(-1)?.type).toBe(type)),
      };
    };
    const workspace = () => store.getWorkspace(owner, id);
    const submit = () => store.submit(owner, id, "test", randomUUID());
    const expire = () =>
      sql`UPDATE sessions SET sandbox_until=now()-interval '1 second' WHERE id=${id}`;
    try {
      await expect(once(new WebSocket(url, { origin }), "open")).rejects.toThrow("401");
      for (const source of [undefined, "https://untrusted.example"]) {
        await expect(
          once(
            new WebSocket(url, { origin: source, headers: { authorization: authorization(0) } }),
            "open",
          ),
        ).rejects.toThrow("403");
      }
      await connect(1).wait("error");
      await connect(0, "sbx-stale").wait("error");
      unavailable = true;
      await connect().wait("error");
      unavailable = false;
      advertisedScope = "d".repeat(64);
      await connect().wait("error");
      advertisedScope = sandboxScope;
      expect(opens).toHaveLength(0);
      const before = await workspace();
      if (!before) throw Error("Missing workspace");
      const client = connect();
      await client.wait("ready");
      expect(opens).toEqual([
        {
          type: "open",
          sandboxScope,
          sessionId: id,
          id: sandbox.id,
          target,
          workspaceVersion,
          workCheckpoint,
        },
      ]);
      await connect().wait("error");
      expect(await submit()).toBe("SESSION_BUSY");
      expect((await workspace())?.running).toBe(true);
      expect(await store.commitWorkspace(owner, before.ref, randomUUID())).toBe("SESSION_BUSY");
      expect(
        await reserveSandbox(id, { actor: owner, command: { action: "destroy", id: sandbox.id } }),
      ).toBe(409);
      expect(await dueSandboxes()).not.toContainEqual({ id });
      expect(opens).toHaveLength(1);
      client.socket.send(JSON.stringify({ type: "input", data: "pwd\r" }));
      await client.wait("output");
      expect(input).toEqual(["pwd\r"]);
      failSave = true;
      client.socket.send(JSON.stringify({ type: "save" }));
      await client.wait("error");
      expect((await workspace())?.ref.workCheckpoint).toBe(workCheckpoint);
      failSave = false;
      client.socket.send(JSON.stringify({ type: "save" }));
      await client.wait("saved");
      expect((await workspace())?.ref.workCheckpoint).toBe(checkpoints[0]);
      client.socket.send(JSON.stringify({ type: "close" }));
      await client.wait("closed");
      expect(client.events.slice(-2)).toEqual([{ type: "saved" }, { type: "closed" }]);
      expect((await workspace())?.running).toBe(false);
      expect((await workspace())?.ref.workCheckpoint).toBe(checkpoints[1]);
      const disconnected = connect();
      await disconnected.wait("ready");
      expect(opens.at(-1)?.workCheckpoint).toBe(checkpoints[1]);
      disconnected.socket.terminate();
      await vi.waitFor(async () => expect((await readSandbox(owner, id))?.busy).toBe(false));
      expect(checkpoints).toHaveLength(3);
      expect((await workspace())?.ref.workCheckpoint).toBe(checkpoints[2]);
      const revoked = connect();
      await revoked.wait("ready");
      const closed = once(revoked.socket, "close");
      enable(false);
      revoked.socket.send(JSON.stringify({ type: "input", data: "revoked" }));
      expect((await closed)[0]).toBe(1008);
      expect(input).toEqual(["pwd\r"]);
      await vi.waitFor(async () => expect((await readSandbox(owner, id))?.busy).toBe(false));
      await expect(once(connect().socket, "open")).rejects.toThrow("401");
      enable(true);
      const idle = connect();
      await idle.wait("ready");
      const ended = once(idle.socket, "close");
      writeFileSync(accounts, "invalid");
      expect((await ended)[0]).toBe(1008);
      enable(true);
      await vi.waitFor(async () => expect((await readSandbox(owner, id))?.busy).toBe(false));
      const illegal = connect();
      await illegal.wait("ready");
      illegal.socket.send(JSON.stringify(opens[0]));
      await illegal.wait("error");
      expect(illegal.events.at(-1)).toEqual({ type: "error", code: "TERMINAL_PROTOCOL" });
      await vi.waitFor(async () => expect((await readSandbox(owner, id))?.busy).toBe(false));
      const claim = await reserveTerminal(owner, id);
      if (typeof claim === "number") throw Error("Could not claim");
      expect(await updateTerminal(claim, { type: "start" })).toBe(true);
      expect(await updateTerminal(claim, { type: "renew" })).toBe(true);
      expect(await updateTerminal(claim, { type: "closed" })).toBe(true);
      expect(await updateTerminal(claim, { type: "renew" })).toBe(false);
      async function release() {
        const destroy = { action: "destroy" as const, id: sandbox.id };
        await sql`UPDATE sessions SET sandbox_due=now()-interval '1 second' WHERE id=${id}`;
        const before = actions.length;
        expect(await manageSandbox(id)).toBe(503);
        expect(actions.slice(before)).toEqual(["inspect"]);
        expect(await submit()).toBe("SANDBOX_UNCONFIRMED");
        expect((await workspace())?.running).toBe(true);
        expect(await manageSandbox(id, { actor: users[1], command: destroy })).toBe(404);
        expect(
          await manageSandbox(id, { actor: owner, command: { ...destroy, id: "other" } }),
        ).toBe(409);
        expect(await manageSandbox(id, { actor: owner, command: destroy })).toMatchObject({
          state: "released",
          unconfirmed: false,
        });
        expect(actions.slice(before)).toEqual(["inspect", "destroy"]);
        remote = "running";
      }
      const failed = connect();
      await failed.wait("ready");
      failStop = true;
      failed.socket.send(JSON.stringify({ type: "close" }));
      await failed.wait("error");
      expect(failed.events.at(-1)).toEqual({ type: "error", code: "TERMINAL_STOP_UNKNOWN" });
      expect((await workspace())?.ref.workCheckpoint).toBe(checkpoints.at(-1));
      await expire();
      expect(await submit()).toBe("SANDBOX_UNCONFIRMED");
      await release();
      await sql`UPDATE sessions SET sandbox=${sql.json(sandbox)} WHERE id=${id}`;
      failStop = false;
      const stale = connect();
      await stale.wait("ready");
      await expire();
      expect(await reserveTerminal(owner, id)).toBe(409);
      const previous = await workspace();
      stale.socket.send(JSON.stringify({ type: "save" }));
      await stale.wait("error");
      expect(stale.events.at(-1)).toEqual({ type: "error", code: "LEASE_LOST" });
      expect(await workspace()).toEqual(previous);
      expect(await submit()).toBe("SANDBOX_UNCONFIRMED");
      await release();
      await sql`UPDATE sessions SET sandbox=${sql.json(sandbox)} WHERE id=${id}`;
      const interrupted = connect();
      await interrupted.wait("ready");
      for (const agent of ws.clients) agent.terminate();
      await interrupted.wait("error");
      await vi.waitFor(async () => expect((await readSandbox(owner, id))?.busy).toBe(false));
      expect(await submit()).toBe("SANDBOX_UNCONFIRMED");
      await expire();
      expect(await submit()).toBe("SANDBOX_UNCONFIRMED");
      expect(await reserveTerminal(owner, id)).toBe(409);
      await release();
      await sql`UPDATE sessions SET sandbox=${sql.json(sandbox)} WHERE id=${id}`;
      const submitted = await submit();
      if (!submitted || typeof submitted === "string") throw Error("Run admission failed");
      await connect().wait("error");
      const lease = await store.claim(submitted.data.id);
      if (!lease) throw Error("Run missing");
      const stop = { action: "stop", id: sandbox.id, port: 5173, revision: "a".repeat(64) };
      const service = (index: number, payload: object) =>
        app.inject({
          url: `/v1/sessions/${id}/sandbox/services`,
          method: "POST",
          headers: { authorization: authorization(index) },
          payload,
        });
      expect((await service(0, stop)).statusCode).toBe(409);
      await store.finish(lease, "INTERRUPTED");
      expect((await service(1, stop)).statusCode).toBe(404);
      expect((await service(0, { ...stop, id: "replacement" })).statusCode).toBe(409);
      expect((await service(0, { ...stop, command: "echo invalid" })).statusCode).toBe(400);
      advertisedScope = "d".repeat(64);
      const preview = () =>
        app.inject({
          method: "POST",
          url: `/v1/sessions/${id}/preview`,
          headers: { authorization: authorization(0), origin, host: new URL(origin).host },
          payload: { port: 5173 },
        });
      expect((await preview()).json()).toEqual({ state: "unavailable" });
      expect(previews).toEqual([]);
      expect((await service(0, stop)).statusCode).toBe(503);
      expect((await service(0, { action: "list", id: sandbox.id })).json()).toEqual({
        state: "unavailable",
      });
      advertisedScope = sandboxScope;
      await preview();
      expect(previews).toEqual([sandboxScope]);
      expect(serviceCalls).toBe(0);
      expect((await service(0, stop)).json()).toEqual({ state: "stopped" });
      expect((await readSandbox(owner, id))?.busy).toBe(false);
      expect((await service(0, stop)).json()).toEqual({ state: "unknown" });
      expect(serviceCalls).toBe(2);
      expect(await submit()).toBe("SANDBOX_UNCONFIRMED");
      await expire();
      expect(await submit()).toBe("SANDBOX_UNCONFIRMED");
      expect(await reserveTerminal(owner, id)).toBe(409);
      expect((await service(0, stop)).statusCode).toBe(409);
      expect(serviceCalls).toBe(2);
      await release();

      // schema-migrations.test.ts verifies the legacy conversion in an isolated schema.
      // Never replay an old baseline over the current shared event trigger.
      await sql`UPDATE sessions SET sandbox=${sql.json({ ...sandbox, pending: { action: "terminal", token: randomUUID() } })},
        sandbox_until=NULL,sandbox_due=clock_timestamp() WHERE id=${id}`;
      expect(await submit()).toBe("SANDBOX_UNCONFIRMED");
      expect(await reserveTerminal(owner, id)).toBe(409);
      await release();
    } finally {
      for (const client of ws.clients) client.terminate();
      ws.close();
      server.close();
      await app.close();
      await store.closeStore();
      await sql.end();
      vi.doUnmock("../../apps/control-plane/src/http/preview-gateway.ts");
      rmSync(dir, { recursive: true });
      vi.unstubAllEnvs();
    }
  },
  25000,
);
