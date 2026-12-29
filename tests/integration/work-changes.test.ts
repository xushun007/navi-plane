import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { bashSession } from "../../apps/agent-server/src/tools/bash/bash.ts";
import { prepareWorkspace } from "../../apps/agent-server/src/workspace/workspace.ts";
import { localPrincipal as actor } from "../../apps/control-plane/src/identity/provider.ts";

it.skipIf(!process.env.NAVI_TEST_DATABASE_URL)(
  "compares fenced Bash changes across runs and restores only a matching idle work version",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "navi-changes-"));
    const server = createServer().listen(0, "127.0.0.1");
    await once(server, "listening");
    const addr = server.address();
    if (!addr || typeof addr === "string") throw Error();
    server.close();
    const endpoint = `http://127.0.0.1:${addr.port}`;
    const token = randomUUID();
    vi.stubEnv("DATABASE_URL", process.env.NAVI_TEST_DATABASE_URL);
    vi.stubEnv("AGENT_URLS", endpoint);
    vi.stubEnv("AGENT_TOKEN", token);
    vi.stubEnv("NAVI_USERS", "");
    vi.stubEnv("LOG_LEVEL", "silent");
    vi.stubEnv("NAVI_DATA_DIR", root);
    const agent = spawn(process.execPath, ["--import", "tsx", "apps/agent-server/src/index.ts"], {
      env: {
        HOME: root,
        PATH: process.env.PATH,
        AGENT_PORT: String(addr.port),
        AGENT_TOKEN: token,
        NAVI_DATA_DIR: root,
        LOG_LEVEL: "silent",
      },
      stdio: "inherit",
    });
    const store = await import("../../apps/control-plane/src/storage.ts");
    const { app } = await import("../../apps/control-plane/src/http/app.ts");
    try {
      await vi.waitFor(
        async () =>
          expect(
            (
              await fetch(`${endpoint}/capabilities`, {
                headers: { Authorization: `Bearer ${token}` },
              })
            ).ok,
          ).toBe(true),
        { timeout: 10000 },
      );
      const { id } = await store.createSession(actor, {
        model: "fixture",
        ref: "b".repeat(64),
        sandbox: true,
      });
      async function begin() {
        const result = await store.submit(actor, id, "change", randomUUID());
        if (!result || typeof result === "string") throw Error("submit");
        const lease = await store.claim(result.data.id);
        if (!lease) throw Error("claim");
        const input = await store.loadInput(lease);
        if (!input) throw Error("input");
        const run = await prepareWorkspace(input);
        const bash = bashSession(run.cwd, [], new AbortController().signal);
        const write = async (command: string) => {
          expect(await bash(command)).toMatchObject({ exitCode: 0, stderr: "" });
          const key = await run.checkpoint();
          if (!key) throw Error("missing checkpoint");
          await store.updateSteps(
            lease,
            [{ id: randomUUID(), tool: "bash", status: "success" }],
            key,
          );
        };
        return { lease, run, write, bash };
      }
      const first = await begin();
      await first.write("echo original > notes; echo old > removed");
      await store.succeed(
        first.lease,
        {
          workspaceVersion: await first.run.snapshot(),
          harnessState: null,
        },
        undefined,
        [
          { name: "probe.html", content: "<p>saved</p>" },
          { name: "NOTES", content: "never replace" },
        ],
      );
      await first.run.discard();
      const outputs = (await store.getRun(actor, first.lease.id))?.files;
      if (!outputs?.length) throw Error("missing outputs");
      const base = `/v1/sessions/${id}/workspace`;
      const start = (await app.inject(base)).json();
      expect(start.entries.map((e: { path: string }) => e.path)).not.toContain("probe.html");
      const copy = (fileId: string, version: string, extra = {}) =>
        app.inject({
          method: "POST",
          url: `${base}/import`,
          payload: { fileId, version, ...extra },
        });
      expect((await copy(outputs[0].id, start.version, { content: "injected" })).statusCode).toBe(
        400,
      );
      expect((await copy(randomUUID(), start.version)).statusCode).toBe(404);
      expect((await copy(outputs[1].id, start.version)).json()).toEqual({ code: "PATH_EXISTS" });
      const imported = await copy(outputs[0].id, start.version);
      expect(imported.statusCode).toBe(200);
      expect((await copy(outputs[0].id, start.version)).json()).toEqual({ code: "STALE_VERSION" });
      expect((await copy(outputs[0].id, imported.json().version)).json()).toEqual({
        code: "PATH_EXISTS",
      });
      const upload = (
        name: string,
        version = imported.json().version,
        content = "标题,值\r\na,1",
      ) =>
        app.inject({ method: "POST", url: `${base}/upload`, payload: { name, version, content } });
      for (const name of ["../bad.txt", ".hidden.txt", "script.sh", "a/b.json", "bad\\a.csv"]) {
        expect((await upload(name)).statusCode).toBe(400);
      }
      expect((await upload("data.csv", undefined, "中".repeat(43000))).statusCode).toBe(400);
      expect((await upload("data.csv", undefined, "a\0b")).statusCode).toBe(400);
      expect((await upload("data.csv", start.version)).statusCode).toBe(409);
      const other = await store.createSession(
        { ...actor, ownerId: "other" },
        { model: "fixture", ref: "b".repeat(64), sandbox: true },
      );
      const noBash = await store.createSession(actor, null);
      for (const session of [other, noBash]) {
        expect(
          (
            await app.inject({
              method: "POST",
              url: `/v1/sessions/${session.id}/workspace/upload`,
              payload: { version: start.version, name: "data.csv", content: "blocked" },
            })
          ).statusCode,
        ).toBe(404);
      }
      const added = await upload("data.csv");
      expect(added.statusCode).toBe(200);
      expect((await upload("DATA.csv", added.json().version, "other")).json()).toEqual({
        code: "PATH_EXISTS",
      });
      const second = await begin();
      expect((await upload("extra.txt", added.json().version)).json()).toEqual({
        code: "SESSION_BUSY",
      });
      expect((await second.bash("cat data.csv")).stdout).toBe("标题,值\r\na,1");
      expect((await copy(outputs[0].id, imported.json().version)).json()).toEqual({
        code: "SESSION_BUSY",
      });
      expect((await second.bash("cat probe.html")).stdout).toBe("<p>saved</p>");
      await second.write("echo intermediate > notes");
      await second.write("echo revised > notes; mv removed image && echo AP8= | base64 -d > image");
      const url = `/v1/sessions/${id}/workspace/changes/${second.lease.id}`;
      expect((await app.inject(url)).statusCode).toBe(404);
      await store.finish(second.lease, "INTERRUPTED");
      await second.run.discard();
      await store.updateSteps(second.lease, [], randomUUID());
      expect((await store.getRun(actor, second.lease.id))?.workChanges).toBe(true);
      expect(
        await store.workHistory({ ...actor, ownerId: "other" }, id, second.lease.id),
      ).toBeUndefined();
      const state = (await app.inject(url)).json();
      expect(state.changes).toMatchObject([
        { path: "image", format: "binary", lines: null },
        { path: "notes", kind: "modified", lines: { added: 1, deleted: 1 } },
        { path: "removed", kind: "deleted" },
      ]);
      expect((await app.inject(`${url}?path=notes`)).json()).toEqual({
        before: "original\n",
        after: "revised\n",
      });
      const restore = (version: string, point: string) =>
        app.inject({ url: `${url}/restore`, method: "POST", payload: { version, point } });
      expect((await restore(state.version, "before")).statusCode).toBe(200);
      expect((await restore(state.version, "after")).statusCode).toBe(409);
      const third = await begin();
      try {
        expect((await third.bash("cat notes removed")).stdout).toBe("original\nold\n");
        expect((await restore((await app.inject(url)).json().version, "after")).statusCode).toBe(
          409,
        );
      } finally {
        await store.finish(third.lease, "INTERRUPTED");
        await third.run.discard();
      }
      const version = (await app.inject(url)).json().version;
      expect((await restore(version, "after")).statusCode).toBe(200);
      const fourth = await begin();
      try {
        expect((await fourth.bash("cat notes")).stdout).toBe("revised\n");
      } finally {
        await store.finish(fourth.lease, "INTERRUPTED");
        await fourth.run.discard();
      }
    } finally {
      await app.close();
      await store.closeStore();
      if (agent.exitCode === null && agent.kill()) await once(agent, "exit");
      vi.unstubAllEnvs();
      await rm(root, { recursive: true, force: true });
    }
  },
  25000,
);
