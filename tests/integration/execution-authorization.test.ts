import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import postgres from "postgres";
import { expect, it, vi } from "vitest";
import { executionProtocol } from "../../packages/protocol/src/internal.ts";

const database = process.env.NAVI_TEST_DATABASE_URL;
it.skipIf(!database)(
  "rechecks the Session owner after dispatch contention and preserves prior grants",
  async () => {
    if (!database) throw Error();
    const root = await mkdtemp(join(tmpdir(), "navi-authorization-"));
    const file = join(root, "users.json");
    const actor = { tenantId: randomUUID(), ownerId: "one" };
    const user = { ...actor, username: "alice", password: randomUUID() };
    const other = { ...user, tenantId: randomUUID(), username: "bob", password: randomUUID() };
    const update = (disabled: boolean) =>
      writeFile(file, JSON.stringify([{ ...user, disabled }, other]));
    await update(false);
    const node = {
      runtimeId: randomUUID(),
      executionProtocol,
      active: 0,
      capacity: 4,
      target: null,
    };
    const received: string[] = [];
    const agent = createServer(async (req, res) => {
      if (req.url === "/capabilities") return res.end(JSON.stringify(node));
      if (req.url !== "/execute") return res.writeHead(404).end();
      let body = "";
      for await (const chunk of req) body += chunk;
      received.push(JSON.parse(body).runId);
      // A removal after the grant must not discard the result.
      await update(true);
      res.end('{"type":"delta","text":"done"}\n{"type":"done","publication":null}\n');
    });
    await new Promise<void>((resolve) => agent.listen(0, "127.0.0.1", resolve));
    const addr = agent.address();
    if (!addr || typeof addr === "string") throw Error();
    vi.stubEnv("DATABASE_URL", database);
    vi.stubEnv("AGENT_TOKEN", randomUUID());
    vi.stubEnv("AGENT_URLS", `http://127.0.0.1:${addr.port}`);
    vi.stubEnv("NAVI_USERS", "");
    vi.stubEnv("NAVI_USERS_FILE", file);
    vi.stubEnv("RUN_OWNER_DAILY_TOKENS", "10");
    vi.stubEnv("RUN_TENANT_DAILY_TOKENS", "10");
    vi.stubEnv("RUN_TOKEN_RESERVATION", "10");
    vi.stubEnv("LOG_LEVEL", "silent");
    const sql = postgres(database);
    const { app } = await import("../../apps/control-plane/src/http/app.ts");
    const store = await import("../../apps/control-plane/src/storage.ts");
    const { execute } = await import("../../apps/control-plane/src/modules/runs/execute.ts");
    const authorization = `Basic ${Buffer.from(`${user.username}:${user.password}`).toString("base64")}`;
    const login = async () =>
      (await app.inject({ url: "/v1/me", headers: { authorization } })).statusCode;
    async function reserve() {
      const result = await store.submit(actor, null, "hello", randomUUID());
      if (!result || typeof result === "string") throw Error();
      const lease = await store.claim(result.data.id);
      if (!lease) throw Error();
      return lease;
    }
    async function read(id: string) {
      const [row] =
        await sql`SELECT status, token_reservation, dispatched, "runtimeId", failure, finished IS NOT NULL AS terminal FROM runs WHERE id=${id}`;
      return row;
    }
    try {
      expect(await login()).toBe(200);
      const pending = await reserve();
      const invalid = await reserve();
      const active = await reserve();
      let waiting: Promise<void> | undefined;
      await sql.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(4311007)`;
        waiting = execute(pending, app.log);
        await expect
          .poll(async () => {
            const [row] =
              await tx`SELECT EXISTS(SELECT FROM pg_stat_activity WHERE pg_backend_pid()=ANY(pg_blocking_pids(pid))) AS waiting`;
            return row.waiting;
          })
          .toBe(true);
        await update(true);
      });
      await waiting;
      expect(await read(pending.id)).toMatchObject({
        status: "FAILED",
        failure: "authorization_revoked",
        dispatched: false,
        token_reservation: null,
        runtimeId: null,
        terminal: true,
      });
      expect(await login()).toBe(401);
      await writeFile(file, "");
      expect(await login()).toBe(503);
      await execute(invalid, app.log);
      expect(await read(invalid.id)).toMatchObject({
        status: "FAILED",
        failure: "identity_unavailable",
        dispatched: false,
        token_reservation: null,
        terminal: true,
      });
      expect(received).toEqual([]);
      await update(false);
      expect(await login()).toBe(200);
      expect(await store.claim(pending.id)).toBeUndefined();
      await execute(active, app.log);
      expect(await login()).toBe(401);
      expect(received).toEqual([active.id]);
      expect(await read(active.id)).toMatchObject({
        status: "SUCCEEDED",
        dispatched: true,
        token_reservation: 10,
        runtimeId: node.runtimeId,
        terminal: true,
      });
    } finally {
      await app.close();
      agent.closeAllConnections();
      agent.close();
      await Promise.all([store.closeStore(), sql.end()]);
      await rm(root, { recursive: true, force: true });
      vi.unstubAllEnvs();
    }
  },
  20000,
);
