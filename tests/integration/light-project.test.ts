import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { claude } from "../../apps/agent-server/src/harness/claude/claude.ts";
import { localPrincipal } from "../../apps/control-plane/src/identity/provider.ts";
import { projectInput, projectRecord } from "../../packages/protocol/src/index.ts";
import { messagesFixture } from "../fixtures/messages.ts";

it.skipIf(!process.env.NAVI_TEST_DATABASE_URL)(
  "shares private project references across sessions and tasks and snapshots SDK context",
  async () => {
    const url = process.env.NAVI_TEST_DATABASE_URL;
    if (!url) throw new Error("Use an isolated test database");
    const root = await mkdtemp(join(tmpdir(), "navi-project-"));
    vi.stubEnv("DATABASE_URL", url);
    vi.stubEnv("NAVI_DATA_DIR", root);
    vi.stubEnv("NAVI_USERS", "");
    vi.stubEnv("AGENT_TOKEN", randomUUID());
    vi.stubEnv("LOG_LEVEL", "silent");
    const { server, requests } = messagesFixture();
    const { app } = await import("../../apps/control-plane/src/http/app.ts");
    const store = await import("../../apps/control-plane/src/storage.ts");
    try {
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("No local port");
      const provider = {
        model: "deepseek-flash",
        key: "fixture-only",
        baseURL: `http://127.0.0.1:${address.port}`,
      };
      const target = { model: provider.model, ref: "a".repeat(64) };
      function post(url: string, payload: object, key = randomUUID()) {
        return app.inject({ url, method: "POST", headers: { "idempotency-key": key }, payload });
      }
      const body = projectInput.parse({
        name: "轻量项目",
        description: "project-note-one",
        resources: [{ kind: "document", url: "https://docs.example.org/reference" }],
      });
      for (const url of [
        "file:///tmp/file",
        "https://example.org/?token=123",
        "https://user:secret@example.org",
      ]) {
        expect(
          (await post("/v1/projects", { ...body, resources: [{ kind: "repository", url }] }))
            .statusCode,
        ).toBe(400);
      }
      const key = randomUUID();
      const project = projectRecord.parse((await post("/v1/projects", body, key)).json());
      const projectId = project.id;
      expect((await post("/v1/projects", { ...body, name: "different" }, key)).statusCode).toBe(
        409,
      );
      expect((await app.inject("/v1/projects")).json()).toContainEqual(project);
      const spec = { goal: "分析", criteria: "证据明确", inputVersion: "v1", deliverable: "报告" };
      for (const actor of [
        { ...localPrincipal, tenantId: randomUUID() },
        { ...localPrincipal, ownerId: randomUUID() },
      ]) {
        expect(await store.listProjects(actor)).toEqual([]);
        expect(await store.updateProject(actor, projectId, body)).toBeUndefined();
        expect(await store.createSession(actor, null, projectId)).toBeUndefined();
        expect(await store.createTask(actor, randomUUID(), { ...spec, projectId })).toBeUndefined();
      }
      const chatKey = randomUUID();
      const text = "inspect-this";
      const chat = (await post("/v1/runs", { text, projectId }, chatKey)).json();
      expect(chat.text).toBe(text);
      expect((await post("/v1/runs", { text }, chatKey)).statusCode).toBe(409);
      expect((await post("/v1/runs", { text, projectId: randomUUID() })).statusCode).toBe(404);
      const sessionId = (await post("/v1/sessions", { projectId })).json().id;
      const bound = (await post("/v1/tasks", { ...spec, sessionId })).json();
      expect((await app.inject(`/v1/tasks/${bound.id}`)).json().spec.projectId).toBe(projectId);
      expect(
        (await post("/v1/tasks", { ...spec, sessionId, projectId: randomUUID() })).statusCode,
      ).toBe(404);
      const task = (await post("/v1/tasks", { ...spec, projectId })).json();
      expect(
        (
          await post(`/v1/tasks/${task.id}/actions`, {
            action: "run",
            revision: 0,
            instruction: "检查",
          })
        ).statusCode,
      ).toBe(200);
      const scheduled = (await app.inject(`/v1/tasks/${task.id}`)).json();
      for (const id of [chat.id, scheduled.attempts[0].id]) {
        const pending = await store.claim(id);
        if (!pending) throw Error("Missing project run");
        expect((await store.loadInput(pending))?.projectContext).toEqual(body);
        await store.finish(pending, "INTERRUPTED");
      }
      expect((await app.inject("/v1/sessions")).json()).toEqual(
        expect.arrayContaining(
          [chat.sessionId, scheduled.sessionId, sessionId].map((id) =>
            expect.objectContaining({ id, projectId }),
          ),
        ),
      );
      const selected = await store.createSession(localPrincipal, target, projectId);
      if (!selected) throw Error("Missing session");
      const path = `/v1/sessions/${selected.id}/runs`;
      expect((await post(path, { text, projectId })).statusCode).toBe(400);
      const initial = (await post(path, { text })).json();
      const updated = { ...body, description: "project-note-two" };
      expect(
        (await app.inject({ url: `/v1/projects/${projectId}`, method: "PUT", payload: updated }))
          .statusCode,
      ).toBe(200);
      expect((await post("/v1/projects", body, key)).json()).toEqual({ ...updated, id: projectId });
      const lease = await store.claim(initial.id);
      if (!lease) throw Error("Missing lease");
      const input = await store.loadInput(lease);
      if (!input) throw Error("Missing context");
      expect(input.projectContext).toEqual(body);
      expect(input.text).toBe(text);
      await store.dispatch(lease, [
        { runtimeId: randomUUID(), capacity: 1, active: 0, endpoint: "http://localhost", target },
      ]);
      const events = [];
      for await (const event of claude(input, new AbortController(), provider)) events.push(event);
      const result = events.at(-1);
      if (result?.type !== "done") throw Error("SDK failed");
      expect(requests[0]).toContain(body.description);
      expect(requests[0]).toContain(body.resources[0].url);
      expect(requests[0]).not.toContain(updated.description);
      expect(await store.succeed(lease, result.publication, result.usage, result.artifacts)).toBe(
        true,
      );
      expect((await app.inject(path)).body).not.toContain(body.description);
      const next = (await post(path, { text: "继续" })).json();
      const nextLease = await store.claim(next.id);
      if (!nextLease) throw Error("Missing next lease");
      expect((await store.loadInput(nextLease))?.projectContext).toEqual(updated);
      await store.finish(nextLease, "INTERRUPTED");
    } finally {
      await app.close();
      await store.closeStore();
      server.close();
      server.closeAllConnections();
      vi.unstubAllEnvs();
      await rm(root, { recursive: true, force: true });
    }
  },
  30000,
);
