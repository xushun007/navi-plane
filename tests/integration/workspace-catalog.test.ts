import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { workspaceServer } from "../../apps/agent-server/src/workspace/server.ts";
import { executionProtocol } from "../../packages/protocol/src/internal.ts";

it.skipIf(!process.env.NAVI_TEST_DATABASE_URL)(
  "keeps cloud workspace state and reads independent of compute and serializes writers",
  async () => {
    const ref = "d".repeat(64);
    const selected = {
      ref,
      model: "cloud",
      sandbox: true,
      cloud: {
        storage: "agenticfs" as const,
        workRoot: "volume" as const,
        allowInternet: false,
        allowedDomains: ["github.com"],
      },
    };
    const actor = { tenantId: "local", ownerId: "local" };
    const token = randomUUID();
    const root = await mkdtemp(join(tmpdir(), "navi-storage-"));
    vi.stubEnv("NAVI_DATA_DIR", root);
    const storage = workspaceServer(token);
    const url = await storage.listen({ host: "127.0.0.1", port: 0 });
    const runtime = createServer((_req, res) =>
      res.end(
        JSON.stringify({
          target: selected,
          executionProtocol,
          runtimeId: randomUUID(),
          sandboxScope: "c".repeat(64),
          active: 0,
          capacity: 1,
        }),
      ),
    );
    runtime.listen(0, "127.0.0.1");
    await once(runtime, "listening");
    const address = runtime.address();
    if (!address || typeof address === "string") throw Error("missing port");
    vi.stubEnv("DATABASE_URL", process.env.NAVI_TEST_DATABASE_URL);
    vi.stubEnv("LOG_LEVEL", "silent");
    vi.stubEnv("NAVI_USERS", "");
    vi.stubEnv("AGENT_URLS", `http://127.0.0.1:${address.port}`);
    vi.stubEnv("NAVI_WORKSPACE_URL", url);
    vi.stubEnv("NAVI_WORKSPACE_TOKEN", token);
    const { app } = await import("../../apps/control-plane/src/http/app.ts");
    const store = await import("../../apps/control-plane/src/storage.ts");
    try {
      const post = (url: string, payload: object = {}) =>
        app.inject({ method: "POST", url, payload });
      const base = "/v1/workspaces";
      const created = await post(base, { ref });
      expect(created.statusCode).toBe(200);
      const { id } = created.json();
      const path = `${base}/${id}`;
      runtime.close();
      expect(
        (await storage.inject({ method: "POST", url: "/workspace", payload: {} })).statusCode,
      ).toBe(403);
      expect((await app.inject(path)).json()).toEqual({
        id,
        ref,
        status: "active",
        gitEligible: true,
        storage: "agenticfs",
        workRoot: "volume",
      });
      expect(
        await store.changeWorkspace({ ...actor, ownerId: "other" }, id, "archive"),
      ).toBeUndefined();
      expect(await store.listWorkspaces({ ...actor, tenantId: "other" }, id)).toEqual([]);
      expect((await post(`${path}/archive`)).json().status).toBe("archived");
      expect((await post(`${path}/sessions`)).statusCode).toBe(409);
      await post(`${path}/resume`);
      const git = {
        repo: "https://github.com/example/project",
        branch: "feature/test",
        baseCommit: "a".repeat(40),
      };
      for (const bad of [
        { repo: "https://user:secret@github.com/example/project" },
        { branch: "a/../b" },
        { baseCommit: "main" },
      ]) {
        expect((await post(`${path}/git`, { ...git, ...bad })).statusCode).toBe(400);
      }
      expect((await post(`${path}/git`, git)).json().git).toEqual(git);
      expect((await post(`${path}/git`, { ...git, branch: "different" })).statusCode).toBe(409);
      const [one, two] = await Promise.all([post(`${path}/sessions`), post(`${path}/sessions`)]);
      const sid = one.json().id;
      expect(two.json().id).toBe(sid);
      const pairUrl = `${path}/parallel`;
      const requestKey = randomUUID();
      const input = { a: "first", b: "second" };
      const start = (payload: object = input) =>
        app.inject({
          method: "POST",
          url: pairUrl,
          headers: { "Idempotency-Key": requestKey },
          payload,
        });
      expect((await start({ ...input, repo: "other" })).statusCode).toBe(400);
      expect(
        await store.startPair({ ...actor, ownerId: "other" }, id, requestKey, input),
      ).toBeUndefined();
      const [first, repeat] = await Promise.all([start(), start()]);
      expect(first.statusCode).toBe(200);
      const pair = first.json();
      expect(repeat.json()).toEqual(pair);
      expect((await start({ ...input, b: "changed" })).statusCode).toBe(409);
      expect(await store.listPairs({ ...actor, tenantId: "other" }, id)).toEqual([]);
      expect(new Set([pair.a.sessionId, pair.b.sessionId, sid]).size).toBe(3);
      const lookup = (key: string) =>
        app.inject({ url: pairUrl, headers: { "Idempotency-Key": key } });
      expect((await lookup(requestKey)).json()).toEqual([pair]);
      expect((await lookup(randomUUID())).json()).toEqual([]);
      expect((await lookup("invalid")).statusCode).toBe(400);
      expect(pair.a.branch).not.toBe(pair.b.branch);
      const [a, b] = await Promise.all([store.claim(pair.a.id), store.claim(pair.b.id)]);
      if (!a || !b) throw Error("missing leases");
      for (const [lease, child] of [
        [a, pair.a],
        [b, pair.b],
      ] as const) {
        expect(await store.loadInput(lease)).toMatchObject({
          sessionId: child.sessionId,
          workspaceGit: { ...git, branch: child.branch },
        });
      }
      await post(`/v1/runs/${a.id}/cancel`);
      await store.append(b, "independent output", "delta");
      expect(await store.succeed(b, { workspaceVersion: randomUUID(), harnessState: null })).toBe(
        true,
      );
      expect((await app.inject(pairUrl)).json()).toMatchObject([
        { a: { status: "CANCELLED" }, b: { status: "SUCCEEDED", answer: "independent output" } },
      ]);
      expect((await app.inject(path)).json().git).toEqual(git);
      const files = `/v1/sessions/${sid}/workspace`;
      expect((await app.inject(files)).json()).toMatchObject({
        workspace: { id, git, sessionId: sid },
        volumeState: "offline",
        entries: [],
      });
      expect((await app.inject(`${files}/volume`)).json()).toEqual({ code: "VOLUME_OFFLINE" });
      expect((await app.inject(`${files}/volume?path=../x&version=${ref}`)).statusCode).toBe(400);
      const checkpoint = randomUUID();
      const dir = join(root, sid, "work-checkpoints");
      await mkdir(dir, { recursive: true, mode: 0o700 });
      await writeFile(
        join(dir, checkpoint),
        JSON.stringify({ files: [["/work/demo.txt", "aGk="]], directories: [] }),
        { mode: 0o600 },
      );
      expect(
        await store.commitWorkspace(
          actor,
          { sessionId: sid, workspaceVersion: null, workCheckpoint: null },
          checkpoint,
        ),
      ).toBeUndefined();
      expect((await app.inject(files)).json().entries).toMatchObject([
        { path: "demo.txt", bytes: 2 },
      ]);
      const snapshot = (await app.inject(files)).json();
      expect(snapshot.volumeState).toBe("snapshot");
      expect(
        (await app.inject(`${files}/file?version=${snapshot.version}&path=demo.txt`)).body,
      ).toBe("hi");
      expect(
        (await post(`${files}/import`, { version: snapshot.version, fileId: randomUUID() }))
          .statusCode,
      ).toBe(404);
      const key = randomUUID();
      const run = await store.submit(actor, sid, "test", key);
      if (!run || typeof run === "string") throw Error("expected run");
      expect((await post(`${path}/archive`)).json().code).toBe("SESSION_BUSY");
      const lease = await store.claim(run.data.id);
      if (!lease) throw Error("expected lease");
      expect((await store.loadInput(lease))?.workspaceGit).toEqual(git);
      expect((await store.loadInput(lease))?.workCheckpoint).toBeUndefined();
      await store.finish(lease, "INTERRUPTED");
      await post(`${path}/archive`);
      expect(await store.startPair(actor, id, randomUUID(), input)).toBe("WORKSPACE_UNAVAILABLE");
      expect((await start()).json().a.id).toBe(a.id);
      expect(await store.submit(actor, sid, "test", key)).toMatchObject({
        data: { id: run.data.id },
      });
      expect(await store.submit(actor, sid, "new", randomUUID())).toBe("WORKSPACE_ARCHIVED");
      expect((await app.inject(files)).json().workspace.status).toBe("archived");
      expect(
        (
          await post(`${files}/upload`, {
            version: snapshot.version,
            name: "test.txt",
            content: "data",
          })
        ).json(),
      ).toEqual({ code: "WORKSPACE_ARCHIVED" });
      expect(
        await store.commitWorkspace(
          actor,
          { sessionId: sid, workspaceVersion: null, workCheckpoint: checkpoint },
          randomUUID(),
        ),
      ).toBe("WORKSPACE_ARCHIVED");
      // A warning must not move the writer. Only a confirmed switch can affect a schedule.
      const { client } = await import(
        "../../apps/control-plane/src/infrastructure/postgres/database.ts"
      );
      for (const returnBeforeDue of [false, true]) {
        const original = await store.createSession(actor, selected);
        const work = (await store.getWorkspace(actor, original.id))?.workspace;
        const url = `${base}/${work?.id}/sessions`;
        const earliest = Date.now() + 600000;
        const planned = await store.createTask(actor, randomUUID(), {
          goal: "核对文件",
          inputVersion: "v1",
          deliverable: "报告",
          criteria: "列出差异",
          sessionId: original.id,
          stages: ["核对"],
          startAt: new Date(earliest).toISOString(),
        });
        if (!planned || typeof planned === "string") throw Error("missing scheduled task");
        const request = { fromSessionId: original.id, requestId: randomUUID() };
        const impact = { count: 1, earliest };
        const warning = await post(url, request);
        expect(warning.statusCode).toBe(409);
        expect(warning.json()).toEqual({ code: "SCHEDULED_TASKS", impact });
        expect((await store.getWorkspace(actor, original.id))?.workspace?.sessionId).toBe(
          original.id,
        );
        expect(
          (await post(url, { ...request, acknowledged: { count: 2, earliest } })).statusCode,
        ).toBe(409);
        const switched = (await post(url, { ...request, acknowledged: impact })).json();
        const back = async () =>
          expect(
            (
              await post(url, {
                fromSessionId: switched.id,
                sessionId: original.id,
                requestId: randomUUID(),
              })
            ).json().id,
          ).toBe(original.id);
        if (returnBeforeDue) await back();
        await client`UPDATE tasks SET due_at=now() WHERE id=${planned.id}`;
        const tick = () =>
          store.tickTask((a) => a.tenantId === actor.tenantId && a.ownerId === actor.ownerId);
        expect(await tick()).toBe(true);
        if (!returnBeforeDue) await back();
        expect(await tick()).toBe(false);
        expect(await store.getTask(actor, planned.id)).toMatchObject(
          returnBeforeDue
            ? { count: 1, sessionId: original.id }
            : { count: 0, dispatchError: "WORKSPACE_INACTIVE" },
        );
      }
      const project = await store.createProject(actor, randomUUID(), {
        name: "Shared",
        description: "Only this context",
        resources: [],
      });
      const member = await store.createSession(actor, selected, project.id);
      if (!member) throw Error("missing session");
      const ws = (await store.getWorkspace(actor, member.id))?.workspace;
      const openTurn = async (sessionId: string) => {
        const run = await store.submit(actor, sessionId, "go", randomUUID());
        if (!run || typeof run === "string") throw Error("missing project run");
        const lease = await store.claim(run.data.id);
        if (!lease) throw Error("missing project lease");
        return lease;
      };
      const original = {
        workspaceVersion: randomUUID(),
        harnessState: { format: "claude-v1", ref: randomUUID() },
      };
      expect(await store.succeed(await openTurn(member.id), original)).toBe(true);
      const newMember = (
        await post(`/v1/workspaces/${ws?.id}/sessions`, {
          fromSessionId: member.id,
          requestId: randomUUID(),
        })
      ).json();
      expect(newMember.projectId).toBe(project.id);
      const projectLease = await openTurn(newMember.id);
      expect(await store.loadInput(projectLease)).toMatchObject({
        projectContext: { name: "Shared" },
        history: { total: 0 },
        workspaceVersion: original.workspaceVersion,
        harnessState: null,
      });
      const latest = randomUUID();
      expect(
        await store.succeed(projectLease, { workspaceVersion: latest, harnessState: null }),
      ).toBe(true);
      expect(
        (
          await post(`/v1/workspaces/${ws?.id}/sessions`, {
            fromSessionId: newMember.id,
            requestId: randomUUID(),
            sessionId: member.id,
          })
        ).json().id,
      ).toBe(member.id);
      const resumed = await openTurn(member.id);
      expect(await store.loadInput(resumed)).toMatchObject({
        workspaceVersion: latest,
        transcriptVersion: original.workspaceVersion,
        harnessState: original.harnessState,
        history: { total: 1 },
      });
      await store.finish(resumed, "INTERRUPTED");
      const automatic = await store.createSession(actor, {
        ...selected,
        cloud: { allowInternet: false },
      });
      const automaticInfo = (await app.inject(`/v1/sessions/${automatic.id}/workspace`)).json()
        .workspace;
      expect(automaticInfo.gitEligible).toBe(false);
      expect(await store.changeWorkspace(actor, automaticInfo.id, git)).toBe("GIT_UNAVAILABLE");
      const [admitted, changed] = await Promise.all([
        store.submit(actor, automatic.id, "race", randomUUID()),
        store.changeWorkspace(actor, automaticInfo.id, "archive"),
      ]);
      if (changed === "SESSION_BUSY") {
        if (!admitted || typeof admitted === "string") throw Error("expected run");
        const writer = await store.claim(admitted.data.id);
        if (!writer) throw Error("missing lease");
        await store.finish(writer, "INTERRUPTED");
      } else {
        expect(changed).toMatchObject({ status: "archived" });
        expect(admitted).toBe("WORKSPACE_ARCHIVED");
      }
      const swap = { fromSessionId: sid, requestId: randomUUID() };
      const switchUrl = `${path}/sessions`;
      expect((await post(switchUrl, swap)).json().code).toBe("WORKSPACE_ARCHIVED");
      await post(`${path}/resume`);
      expect(
        await store.changeWorkspace({ ...actor, ownerId: "other" }, id, "sessions", swap),
      ).toBeUndefined();
      const switched = await Promise.all([post(switchUrl, swap), post(switchUrl, swap)]);
      const next = switched[0].json().id;
      expect(next).toBeTruthy();
      expect(next).not.toEqual(sid);
      expect(switched[1].json().id).toEqual(next);
      expect((await app.inject(files)).json().workspace.sessionId).toBe(next);
      expect((await app.inject(`/v1/sessions/${next}/workspace`)).json().entries).toEqual(
        snapshot.entries,
      );
      expect(await store.submit(actor, sid, "inactive", randomUUID())).toBe("WORKSPACE_INACTIVE");
      expect(
        (
          await post(`${files}/upload`, { version: snapshot.version, name: "a.txt", content: "x" })
        ).json().code,
      ).toBe("WORKSPACE_INACTIVE");
      const back = { fromSessionId: next, sessionId: sid, requestId: randomUUID() };
      expect((await post(switchUrl, { ...back, sessionId: automatic.id })).statusCode).toBe(404);
      const active = await store.submit(actor, next, "new conversation", randomUUID());
      if (!active || typeof active === "string") throw Error("missing run");
      expect((await post(switchUrl, back)).json().code).toBe("SESSION_BUSY");
      const nextLease = await store.claim(active.data.id);
      if (!nextLease) throw Error("missing lease");
      expect(await store.loadInput(nextLease)).toMatchObject({
        sessionId: next,
        workspaceKey: sid,
        workspaceGit: git,
        harnessState: null,
        history: { total: 0 },
      });
      await store.finish(nextLease, "INTERRUPTED");
      expect((await post(switchUrl, back)).json().id).toBe(sid);
      expect((await post(switchUrl, swap)).json().code).toBe("STALE_VERSION");
      await post(`${path}/archive`);
      await storage.close();
      expect((await app.inject(files)).statusCode).toBe(503);
      expect((await app.inject(path)).json().status).toBe("archived");
    } finally {
      runtime.close();
      await storage.close();
      await app.close();
      await store.closeStore();
      await rm(root, { recursive: true, force: true });
      vi.unstubAllEnvs();
    }
  },
  25000,
);
