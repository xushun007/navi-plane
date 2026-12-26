import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import postgres from "postgres";
import { expect, it } from "vitest";
import { messagesFixture } from "../fixtures/messages.ts";
import { type Governance, gateway, listen } from "./agentgateway.ts";

const run = promisify(execFile);

it.skipIf(process.env.NAVI_GATEWAY_POSTGRES !== "1")(
  "shares settled budgets across gateways but admits concurrent overshoot",
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "navi-gateway-pg-"));
    const data = join(directory, "data");
    const password = randomUUID();
    const clients: [string, string] = [randomUUID(), randomUUID()];
    const [alice, bob] = clients;
    const passwordFile = join(directory, "password");
    const nodes: Awaited<ReturnType<typeof gateway>>[] = [];
    let started = false;
    let release!: () => void;
    const both = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { server, requests } = messagesFixture(async (index) => {
      if (index === 1) release();
      await both;
    });
    server.prependListener("request", (req) => {
      req.url = req.url?.replace(/^\/anthropic/, "");
    });
    try {
      const upstream = new URL(`http://127.0.0.1:${await listen(server)}/anthropic`);
      await writeFile(passwordFile, password, { mode: 0o600 });
      await run("initdb", [
        "-D",
        data,
        "-U",
        "probe",
        "--pwfile",
        passwordFile,
        "--auth=scram-sha-256",
        "--no-locale",
        "-E",
        "UTF8",
        "--no-sync",
      ]);
      const reservation = createServer();
      const port = await listen(reservation);
      await reservation[Symbol.asyncDispose]();
      await run("pg_ctl", [
        "-D",
        data,
        "-l",
        join(directory, "pg.log"),
        "-o",
        `-h 127.0.0.1 -p ${port} -k ''`,
        "-w",
        "start",
      ]);
      started = true;
      const policy: Governance = { directory, clients, tokens: 10, postgres: { port, password } };
      for (let i = 0; i < 2; i++)
        nodes.push(await gateway(upstream, "fixture-only", "detect", policy));
      async function send(index: number, key: string) {
        const response = await fetch(`${nodes[index].baseURL}/v1/messages`, {
          method: "POST",
          headers: {
            "x-api-key": key,
            "anthropic-version": "2023-06-01",
            "content-type": "application/json",
          },
          body: JSON.stringify({
            model: "deepseek-flash",
            stream: true,
            max_tokens: 100,
            messages: [{ role: "user", content: "hello" }],
          }),
          signal: AbortSignal.timeout(4000),
        });
        const text = await response.text();
        if (response.ok) expect(text).toContain("message_stop");
        return response.status;
      }
      expect(await Promise.all([send(0, alice), send(1, alice)])).toEqual([200, 200]);
      expect(await send(0, bob)).toBe(200);
      expect(await send(0, bob)).toBe(429);
      const sql = postgres({
        host: "127.0.0.1",
        port,
        user: "probe",
        password,
        database: "postgres",
        ssl: false,
        max: 1,
      });
      try {
        await expect
          .poll(
            async () => {
              const rows =
                await sql`select used_amount::int as tokens from budget_usage where used_amount>0 order by used_amount`;
              return rows.map((row) => row.tokens);
            },
            { interval: 250, timeout: 12000 },
          )
          .toEqual([12, 24]);
        // Allow the peer one full refresh cycle after the database commit.
        await delay(5500);
        expect(await send(1, bob)).toBe(429);
        expect(requests).toHaveLength(3);
      } finally {
        await sql.end();
      }
    } finally {
      release();
      await Promise.all(nodes.map((node) => node.close()));
      server.closeAllConnections();
      await server[Symbol.asyncDispose]();
      if (started) await run("pg_ctl", ["-D", data, "-m", "fast", "-w", "stop"]);
      await rm(directory, { recursive: true, force: true });
    }
  },
  40000,
);
