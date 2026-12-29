import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { expect, it, vi } from "vitest";
import { executionProtocol, submissionReceipt } from "../../packages/protocol/src/index.ts";

const database = process.env.NAVI_TEST_DATABASE_URL;
it.skipIf(!database)(
  "authenticates, deduplicates and executes HTTP events using the bound session",
  async () => {
    if (!database) throw Error("Missing database");
    const tenantId = randomUUID();
    const users = [
      { tenantId, ownerId: "one" },
      { tenantId, ownerId: "two" },
      { tenantId: randomUUID(), ownerId: "one" },
    ].map((p, i) => ({ ...p, username: `event${i}`, password: randomUUID() }));
    const token = randomUUID();
    const runtimeId = randomUUID();
    const target = {
      ref: "a".repeat(64),
      model: "test",
      agent: { id: "reviewer", name: "Reviewer", description: "", tools: [] },
    };
    const inputs: unknown[] = [];
    let offline = false;
    const agent = createServer(async (req, res) => {
      if (offline || req.headers.authorization !== `Bearer ${token}`)
        return res.writeHead(503).end();
      if (req.url === "/workspace/probe")
        return res.end(JSON.stringify({ runtimeId, state: "ready" }));
      if (req.url === "/capabilities")
        return res.end(
          JSON.stringify({
            runtimeId,
            executionProtocol,
            active: 0,
            capacity: 4,
            target: null,
            agents: [target],
          }),
        );
      if (req.url !== "/execute") return res.writeHead(404).end();
      let raw = "";
      for await (const chunk of req) raw += chunk;
      inputs.push(JSON.parse(raw));
      res.end(
        JSON.stringify({ type: "delta", text: "review completed" }) +
          "\n" +
          JSON.stringify({
            type: "done",
            publication: { workspaceVersion: randomUUID(), harnessState: null },
          }) +
          "\n",
      );
    });
    agent.listen(0, "127.0.0.1");
    await once(agent, "listening");
    const addr = agent.address();
    if (!addr || typeof addr === "string") throw Error("Missing test node");
    vi.stubEnv("DATABASE_URL", database);
    vi.stubEnv("AGENT_URLS", `http://127.0.0.1:${addr.port}`);
    vi.stubEnv("AGENT_TOKEN", token);
    vi.stubEnv("NAVI_USERS", JSON.stringify(users));
    vi.stubEnv("LOG_LEVEL", "silent");
    const { app } = await import("../../apps/control-plane/src/http/app.ts");
    const store = await import("../../apps/control-plane/src/storage.ts");
    const { execute } = await import("../../apps/control-plane/src/modules/runs/execute.ts");
    const headers = users.map((u) => ({
      authorization: `Basic ${Buffer.from(`${u.username}:${u.password}`).toString("base64")}`,
    }));
    const post = (payload: object, i = 0) =>
      app.inject({ method: "POST", url: "/v1/events", headers: headers[i], payload });
    const get = (url: string, i = 0) => app.inject({ url, headers: headers[i] });
    const origin = { source: "code-review", eventId: "build:123" };
    const body = { ...origin, text: "Review the change", ref: target.ref };
    const perform = async (id: string) => {
      const lease = await store.claim(id);
      if (!lease) throw Error("No job");
      await execute(lease, app.log);
    };
    try {
      expect(
        await store.submitEvent(
          { tenantId: "local", ownerId: "local" },
          { ...body, ref: null },
          null,
        ),
      ).toBe("AUTH_REQUIRED");
      expect(
        (await app.inject({ method: "POST", url: "/v1/events", payload: body })).statusCode,
      ).toBe(401);
      for (const invalid of [
        { tenantId },
        { eventId: "" },
        { sessionId: randomUUID() },
        { source: "\n" },
        { text: "\0" },
      ])
        expect((await post({ ...body, ...invalid })).statusCode).toBe(400);
      expect((await post({ ...body, ref: "b".repeat(64) })).statusCode).toBe(503);
      const replies = await Promise.all(Array.from({ length: 8 }, () => post(body)));
      const receipt = submissionReceipt.parse(replies[0].json());
      const url = `/v1/runs/${receipt.id}`;
      for (const response of replies) {
        expect(response.statusCode).toBe(202);
        expect(response.headers.location).toBe(url);
        expect(response.json()).toEqual(receipt);
      }
      const sessions = (await get("/v1/sessions")).json();
      expect(sessions).toHaveLength(1);
      expect(sessions[0].target).toEqual(target);
      expect((await get(url)).json()).toMatchObject({ status: "RUNNING", origin });
      const next = {
        source: body.source,
        eventId: "build:124",
        sessionId: receipt.sessionId,
        text: "Review again",
      };
      expect((await post(next)).json()).toEqual({ code: "SESSION_BUSY" });
      expect((await post({ ...body, text: "Different" })).json()).toEqual({ code: "KEY_CONFLICT" });
      expect((await post({ ...next, eventId: body.eventId, text: body.text })).statusCode).toBe(
        409,
      );
      expect((await post({ ...body, ref: "b".repeat(64) })).statusCode).toBe(409);
      for (const i of [1, 2]) {
        expect((await get(url, i)).statusCode).toBe(404);
        expect((await post(next, i)).statusCode).toBe(404);
        const other = submissionReceipt.parse((await post(body, i)).json());
        expect(other.id).not.toBe(receipt.id);
        await store.cancelRun(users[i], other.id);
      }
      await perform(receipt.id);
      expect(inputs).toHaveLength(1);
      expect(inputs[0]).toMatchObject({ target, text: body.text });
      expect(JSON.stringify(inputs)).not.toContain(body.eventId);
      expect((await get(url)).json()).toMatchObject({
        status: "SUCCEEDED",
        origin,
        answer: "review completed",
      });
      const stream = (await get(`${url}/events`)).body;
      expect(stream).toContain("run.finished");
      expect(stream.match(/"eventId":"build:123"/g)?.length).toBeGreaterThanOrEqual(2);
      expect(stream).not.toContain(tenantId);
      offline = true;
      expect((await post(body)).json()).toEqual(receipt);
      expect(await store.claim(receipt.id)).toBeUndefined();
      offline = false;
      const follow = submissionReceipt.parse((await post(next)).json());
      expect(follow.sessionId).toBe(receipt.sessionId);
      await perform(follow.id);
      expect(inputs[1]).toMatchObject({ target, text: next.text });
      expect((await post(next)).json()).toEqual(follow);
      const history = (await get(`/v1/sessions/${receipt.sessionId}/runs`)).json();
      expect(history).toHaveLength(2);
      expect(history[1].origin).toEqual({ source: next.source, eventId: next.eventId });
      const separate = submissionReceipt.parse((await post({ ...body, source: "other" })).json());
      expect(separate.id).not.toBe(receipt.id);
      await store.cancelRun(users[0], separate.id);
    } finally {
      agent.close();
      await app.close();
      await store.closeStore();
      vi.unstubAllEnvs();
    }
  },
  15000,
);
