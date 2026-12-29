import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import { expect, it, vi } from "vitest";
import { capabilities, taskDetail } from "../../packages/protocol/src/public.ts";

async function listen(server: Server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  if (!addr || typeof addr === "string") throw Error();
  return addr.port;
}
it.skipIf(!process.env.NAVI_TEST_DATABASE_URL)(
  "dispatches only assigned tasks, records progress and stops the remote request on cancel or idle",
  async () => {
    const secret = randomUUID(),
      token = randomUUID();
    const calls: { body: Record<string, unknown>; authorized: boolean; key?: string | string[] }[] =
      [];
    const closed = new Set<string>();
    let mode = "ok";
    const remote = createServer(async (req, res) => {
      let data = "";
      for await (const chunk of req) data += chunk;
      const body = JSON.parse(data);
      calls.push({
        body,
        authorized: req.headers.authorization === `Bearer ${secret}`,
        key: req.headers["idempotency-key"],
      });
      res.once("close", () => closed.add(body.runId));
      res.writeHead(200, { "Content-Type": "application/x-ndjson" });
      const progress = `${JSON.stringify({ type: "plan", plan: [{ title: "检查变更", status: "in_progress" }] })}\n`;
      res.write(progress.slice(0, 13));
      res.write(progress.slice(13));
      if (mode === "ok")
        res.end(`${JSON.stringify({ type: "result", answer: '{"verdict":"revise"}' })}\n`);
      if (mode === "invalid") res.end(JSON.stringify({ type: "done", publication: null }));
    });
    const endpoint = `http://127.0.0.1:${await listen(remote)}/review`;
    const reserved = createServer();
    const port = await listen(reserved);
    await new Promise<void>((resolve) => reserved.close(() => resolve()));
    const child = spawn(process.execPath, ["--import", "tsx", "apps/agent-server/src/index.ts"], {
      env: {
        PATH: process.env.PATH,
        MODEL_API_KEY: "",
        AGENT_PORT: String(port),
        AGENT_TOKEN: token,
        LOG_LEVEL: "silent",
        NAVI_EXTERNAL_AGENTS: JSON.stringify([
          {
            id: "review",
            name: "Reviewer",
            description: "Read only",
            version: "v1",
            endpoint,
            token: secret,
          },
        ]),
      },
      stdio: "inherit",
    });
    vi.stubEnv("AGENT_TOKEN", token);
    vi.stubEnv("NAVI_USERS", "");
    vi.stubEnv("AGENT_URLS", `http://127.0.0.1:${port}`);
    vi.stubEnv("DATABASE_URL", process.env.NAVI_TEST_DATABASE_URL);
    vi.stubEnv("LOG_LEVEL", "silent");
    vi.stubEnv("RUN_IDLE_TIMEOUT_MS", "1200");
    const { app } = await import("../../apps/control-plane/src/http/app.ts");
    const store = await import("../../apps/control-plane/src/storage.ts");
    const { execute } = await import("../../apps/control-plane/src/modules/runs/execute.ts");
    const post = (path: string, payload: object, key = randomUUID()) =>
      app.inject({
        url: `/v1/${path}`,
        method: "POST",
        payload,
        headers: { "idempotency-key": key },
      });
    try {
      await expect
        .poll(async () => (await app.inject("/v1/capabilities")).json()?.agents?.length, {
          timeout: 10000,
        })
        .toBe(1);
      const response = await app.inject("/v1/capabilities");
      expect(response.body).not.toContain(secret);
      expect(response.body).not.toContain(endpoint);
      const ref = capabilities.parse(response.json()).agents?.[0].ref;
      expect(ref).toBeTruthy();
      expect((await post("runs", { text: "chat", ref })).statusCode).toBe(409);
      expect((await post("sessions", { ref })).statusCode).toBe(409);
      const owner = { tenantId: "local", ownerId: "local" };
      const source = await store.submit(owner, null, "private source message", randomUUID());
      if (!source || typeof source === "string") throw Error();
      const sourceLease = await store.claim(source.data.id);
      if (!sourceLease) throw Error();
      const content = "selected input";
      await store.succeed(sourceLease, null, undefined, [
        { name: "review.txt", content },
        { name: "private.txt", content: "unselected content" },
      ]);
      const file = (await store.getRun(owner, source.data.id))?.files.find(
        (f) => f.name === "review.txt",
      );
      if (!file) throw Error();
      for (mode of ["ok", "invalid", "stop", "idle"]) {
        const inputVersion = mode === "ok" ? file.sha256 : "v1";
        const resultSchema = {
          type: "object",
          properties: { verdict: { type: "string" } },
          required: ["verdict"],
          additionalProperties: false,
        };
        const creation = await post("tasks", {
          goal: "review",
          deliverable: "report",
          inputVersion,
          ...(mode === "ok" && {
            inputArtifact: { sessionId: source.data.sessionId, fileId: file.id },
          }),
          criteria: "test",
          assigneeRef: ref,
          resultSchema,
        });
        const path = `tasks/${creation.json().id}`;
        const action = { action: "run", revision: 0, instruction: "inspect" };
        const key = randomUUID();
        for (let i = 0; i < 2; i++)
          expect((await post(`${path}/actions`, action, key)).statusCode).toBe(200);
        const read = async () => taskDetail.parse((await app.inject(`/v1/${path}`)).json());
        const task = await read();
        const id = task.attempts[0].id;
        const lease = await store.claim(id);
        if (!lease) throw Error();
        const active = execute(lease, app.log);
        if (mode === "stop") {
          await expect
            .poll(async () => (await app.inject(`/v1/runs/${id}`)).json().plan?.[0]?.title)
            .toBe("检查变更");
          expect((await post(`runs/${id}/cancel`, {})).statusCode).toBeLessThan(300);
        }
        await active;
        const completed = await read();
        const call = calls.at(-1);
        expect(call?.authorized).toBe(true);
        expect(call?.key).toBe(id);
        expect(call?.body).toEqual({
          protocol: "navi-task-v1",
          agentId: "review",
          version: "v1",
          runId: id,
          taskId: task.id,
          inputVersion,
          stage: 1,
          resultSchema,
          text: expect.stringContaining("inspect"),
          files:
            mode === "ok"
              ? [{ name: file.name, data: Buffer.from(content).toString("base64") }]
              : [],
        });
        expect(JSON.stringify(call?.body)).not.toContain("private source message");
        if (mode === "ok") {
          expect(completed).toMatchObject({
            status: "REVIEW",
            result: { status: "valid", value: { verdict: "revise" } },
          });
          expect(
            (await post(`sessions/${task.sessionId}/runs`, { text: "private" })).statusCode,
          ).toBe(409);
          expect(
            (
              await post(`${path}/actions`, {
                action: "accept",
                revision: 1,
                runId: id,
                note: "checked",
              })
            ).statusCode,
          ).toBe(200);
          expect((await read()).status).toBe("DELIVERED");
        } else {
          expect(completed.attempts[0]).toMatchObject(
            mode === "stop"
              ? { status: "CANCELLED" }
              : mode === "idle"
                ? { status: "INTERRUPTED", failure: "idle_timeout" }
                : { status: "FAILED", failure: "external_agent" },
          );
          await expect.poll(() => closed.has(id)).toBe(true);
        }
      }
      expect(calls).toHaveLength(4);
    } finally {
      child.kill();
      remote.closeAllConnections();
      remote.close();
      await app.close();
      await store.closeStore();
      vi.unstubAllEnvs();
    }
  },
  25000,
);
