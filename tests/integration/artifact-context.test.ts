import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { claude } from "../../apps/agent-server/src/harness/claude/claude.ts";
import { localPrincipal } from "../../apps/control-plane/src/http/identity.ts";
import { htmlVersions, run } from "../../packages/protocol/src/index.ts";
import { messagesFixture } from "../fixtures/messages.ts";

it.skipIf(!process.env.NAVI_TEST_DATABASE_URL)(
  "binds the saved HTML source to a Run and publishes the SDK edit exactly once",
  async () => {
    const url = process.env.NAVI_TEST_DATABASE_URL;
    if (!url) throw new Error("Use an isolated test database");
    const root = await mkdtemp(join(tmpdir(), "navi-artifact-"));
    vi.stubEnv("DATABASE_URL", url);
    vi.stubEnv("NAVI_DATA_DIR", root);
    vi.stubEnv("NAVI_USERS", "");
    vi.stubEnv("AGENT_TOKEN", randomUUID());
    vi.stubEnv("LOG_LEVEL", "silent");
    const { server, requests } = messagesFixture();
    const { app } = await import("../../apps/control-plane/src/http/app.ts");
    const store = await import("../../apps/control-plane/src/infrastructure/postgres/store.ts");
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
      const session = await store.createSession(localPrincipal, target);
      const other = await store.createSession(localPrincipal, target);
      const path = `/v1/sessions/${session.id}`;
      function post(url: string, payload: object, key = randomUUID()) {
        return app.inject({ url, method: "POST", headers: { "idempotency-key": key }, payload });
      }
      async function claim(id: string) {
        const lease = await store.claim(id);
        if (!lease) throw new Error("No lease");
        return lease;
      }
      async function generate(
        lease: Awaited<ReturnType<typeof claim>>,
        selected?: { name: string; content: string },
      ) {
        const input = await store.loadInput(lease);
        if (!input) throw new Error("Missing execution");
        expect(input.artifactSource).toEqual(selected);
        await store.dispatch(lease, [
          { runtimeId: randomUUID(), capacity: 1, active: 0, endpoint: "http://localhost", target },
        ]);
        const events = [];
        for await (const event of claude(input, new AbortController(), provider))
          events.push(event);
        const result = events.at(-1);
        if (result?.type !== "done") throw new Error("Missing SDK result");
        expect(await store.succeed(lease, result.publication, result.usage, result.artifacts)).toBe(
          true,
        );
        return result;
      }
      const initial = run.parse((await post(`${path}/runs`, { text: "html-file-request" })).json());
      const first = await claim(initial.id);
      const name = "report.html";
      await generate(first);
      const original = (await store.getRun(localPrincipal, initial.id))?.files[0];
      if (!original) throw new Error("Missing HTML");
      const versions = `${path}/files/${original.id}/versions`;
      const content = `<p>user-edit-${randomUUID()}</p>`;
      const blocked = await post(versions, { baseId: original.id, content });
      expect(blocked.statusCode).toBe(403);
      expect(blocked.json()).toEqual({ code: "READ_ONLY" });
      expect((await app.inject(versions)).json()).toEqual([original]);
      // Historical manual versions must remain usable as model context.
      const history = htmlVersions.parse(
        await store.versions(localPrincipal, session.id, original.id, {
          baseId: original.id,
          content,
        }),
      );
      const artifact = { fileId: original.id, baseId: history[1].id };
      const payload = { text: "html-revision-request", artifact };
      const endpoint = `${path}/runs`;
      expect((await post("/v1/runs", payload)).statusCode).toBe(400);
      expect((await post(`/v1/sessions/${other.id}/runs`, payload)).statusCode).toBe(404);
      expect(
        (await post(endpoint, { ...payload, artifact: { ...artifact, content: "forged" } }))
          .statusCode,
      ).toBe(400);
      expect(
        (
          await post(endpoint, { ...payload, artifact: { ...artifact, baseId: original.id } })
        ).json(),
      ).toEqual({ code: "STALE_VERSION" });
      const key = randomUUID();
      const submit = () => post(endpoint, payload, key);
      const [a, b] = await Promise.all([submit(), submit()]);
      const task = run.parse(a.json());
      expect(run.parse(b.json())).toMatchObject({ id: task.id, artifact });
      expect((await post(endpoint, { text: payload.text }, key)).json()).toEqual({
        code: "KEY_CONFLICT",
      });
      expect(
        (await post(versions, { baseId: artifact.baseId, content: "concurrent" })).json(),
      ).toEqual({ code: "READ_ONLY" });
      const lease = await claim(task.id);
      const result = await generate(lease, { name, content });
      expect(requests).toHaveLength(4);
      expect(requests[2]).toContain(content);
      expect(requests[2]).toContain("selectedHtml");
      expect(requests[2]).toContain("html-file-request");
      expect(requests[2]).not.toContain("Historical context from this conversation");
      expect(await store.succeed(lease, result.publication, result.usage, result.artifacts)).toBe(
        false,
      );
      const replay = run.parse((await submit()).json());
      expect(replay).toMatchObject({
        id: task.id,
        status: "SUCCEEDED",
        artifact,
        files: [{ name, originalId: original.id }],
      });
      const output = replay.files[0];
      const updated = htmlVersions.parse((await app.inject({ url: versions })).json());
      expect(updated).toHaveLength(3);
      expect(updated[2].id).toBe(output.id);
      expect((await app.inject({ url: `${path}/files/${output.id}` })).body).toContain("月报 43");
      expect((await app.inject({ url: `${path}/files/${output.id}/versions` })).statusCode).toBe(
        404,
      );
      expect((await post(endpoint, payload)).json()).toEqual({ code: "STALE_VERSION" });
      const persisted = await store.eventPage(localPrincipal, task.id, -1);
      expect(persisted.at(-1)).toMatchObject({ type: "run.finished", run: { artifact } });
      expect(JSON.stringify(persisted)).not.toContain(content);
      const next = run.parse(
        (await post(endpoint, { ...payload, artifact: { ...artifact, baseId: output.id } })).json(),
      );
      const cancelled = await claim(next.id);
      expect((await store.loadInput(cancelled))?.artifactSource?.content).toContain("月报 43");
      await store.cancelRun(localPrincipal, next.id);
      expect(
        await store.succeed(
          cancelled,
          { workspaceVersion: randomUUID(), harnessState: null },
          undefined,
          [{ name, content: "discarded" }],
        ),
      ).toBe(false);
      expect((await post(versions, { baseId: output.id, content: "manual" })).statusCode).toBe(403);
      expect((await app.inject(versions)).json()).toEqual(updated);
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
