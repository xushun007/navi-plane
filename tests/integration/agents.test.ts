import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { exampleServer } from "../../apps/agent-server/src/examples/mcp.ts";
import { capabilities, run, session, workList } from "../../packages/protocol/src/index.ts";
import { messagesFixture } from "../fixtures/messages.ts";

async function endpoint(server: Server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No local port");
  return address.port;
}

it.skipIf(!process.env.NAVI_TEST_DATABASE_URL)(
  "binds two versions of one agent to their matching SDK runtime without exposing instructions",
  async () => {
    const database = process.env.NAVI_TEST_DATABASE_URL;
    if (!database) throw new Error("Use an isolated test database");
    const root = await mkdtemp(join(tmpdir(), "navi-agents-"));
    let hold: Promise<void> | undefined;
    const { server, requests } = messagesFixture(async (index) => {
      if (requests[index].includes("toolu_bash") || requests[index].includes("steer-file-request"))
        await hold;
    });
    const children: ChildProcess[] = [];
    const token = randomUUID();
    const secrets = /private-role-|fixture-only|instructions|baseURL/;
    const mcp = exampleServer();
    const reservations = [createServer(), createServer()];
    try {
      const url = `http://127.0.0.1:${await endpoint(mcp)}/mcp`;
      const baseURL = `http://127.0.0.1:${await endpoint(server)}`;
      const ports = await Promise.all(reservations.map(endpoint));
      for (const [i, port] of ports.entries()) {
        reservations[i].close();
        const agent = {
          id: "writer",
          name: "Writer",
          model: "deepseek-flash",
          instructions: `private-role-${i}`,
          ...(i === 0 && { skills: ["review-guide"], mcp: ["sample"] }),
          tools: i === 0 ? [] : ["save_file", "bash"],
        };
        children.push(
          spawn(process.execPath, ["--import", "tsx", "apps/agent-server/src/index.ts"], {
            env: {
              PATH: process.env.PATH,
              HOME: root,
              NAVI_DATA_DIR: root,
              AGENT_PORT: String(port),
              AGENT_TOKEN: token,
              NAVI_MCP_SERVERS: JSON.stringify([
                {
                  name: "sample",
                  url,
                  tools: ["lookup"],
                  ...(i === 1 && { toolSearch: true, requireApproval: ["lookup"] }),
                },
              ]),
              NAVI_AGENTS: JSON.stringify([agent]),
              NAVI_DEFAULT_CAPABILITIES:
                i === 0
                  ? JSON.stringify({ skills: ["review-guide"], mcp: ["sample"] })
                  : JSON.stringify({ mcp: ["sample"] }),
              NAVI_DEFAULT_SANDBOX: String(i === 1),
              MODEL_NAME: "default-model",
              MODEL_API_KEY: "fixture-only",
              MODEL_BASE_URL: baseURL,
              LANGFUSE_BASE_URL: "",
              LOG_LEVEL: "silent",
            },
            stdio: "inherit",
          }),
        );
      }
      vi.stubEnv("NAVI_USERS", "");
      vi.stubEnv("DATABASE_URL", database);
      vi.stubEnv("AGENT_TOKEN", token);
      vi.stubEnv("AGENT_URLS", ports.map((p) => `http://127.0.0.1:${p}`).join(","));
      vi.stubEnv("LOG_LEVEL", "silent");
      const { app } = await import("../../apps/control-plane/src/http/app.ts");
      const store = await import("../../apps/control-plane/src/storage.ts");
      const { execute } = await import("../../apps/control-plane/src/modules/runs/execute.ts");
      const { probe } = await import("../../apps/control-plane/src/modules/scheduling/registry.ts");
      try {
        await expect
          .poll(async () => (await probe()).filter(Boolean).length, { timeout: 10000 })
          .toBe(2);
        const nodes = await probe();
        const response = await app.inject("/v1/capabilities");
        expect(response.body).not.toMatch(secrets);
        const { target, agents, defaults } = capabilities.parse(response.json());
        expect(target?.model).toBe("default-model");
        if (agents?.length !== 2) throw new Error("Missing agents");
        expect(agents[0].ref).not.toBe(agents[1].ref);
        for (const [i, profile] of agents.entries()) {
          const key = randomUUID();
          const submit = () =>
            app.inject({
              method: "POST",
              url: "/v1/runs",
              headers: { "idempotency-key": key },
              payload: {
                ref: profile.ref,
                text: i === 0 ? "capability-regression" : "plan-regression bash-file-request",
                instructions: "browser-override",
                tools: ["save_file"],
              },
            });
          const first = run.parse((await submit()).json());
          expect((await submit()).json()).toMatchObject({ id: first.id });
          const list = await app.inject("/v1/sessions");
          expect(list.body).not.toMatch(secrets);
          expect(
            session
              .array()
              .parse(list.json())
              .find((s) => s.id === first.sessionId)?.target,
          ).toEqual(profile);
          const lease = await store.claim(first.id);
          if (!lease) throw new Error("Missing lease");
          await execute(lease, app.log);
          const history = await app.inject(`/v1/sessions/${first.sessionId}/runs`);
          expect(history.body).not.toMatch(secrets);
          const [result] = run.array().parse(history.json());
          expect(result).toMatchObject({ status: "SUCCEEDED", runtimeId: nodes[i]?.runtimeId });
          expect(result.files).toHaveLength(i);
          const raw = requests.find((r) => r.includes(first.text));
          expect(raw).toContain(`private-role-${i}`);
          expect(raw).not.toContain("browser-override");
          expect(raw).toContain('"model":"deepseek-flash"');
          const snapshot = await app.inject(`/v1/sessions/${first.sessionId}/workspace`);
          if (i === 0) {
            expect(snapshot.statusCode).toBe(404);
            expect(raw).not.toContain("mcp__shell__bash");
            expect(raw).toContain("评审变更或技术方案");
            expect(raw).not.toContain("优先检查数据丢失");
            expect(requests.some((r) => r.includes("优先检查数据丢失"))).toBe(true);
            expect(requests.some((r) => r.includes("coordinates agents"))).toBe(true);
            expect(result.steps).toMatchObject([
              { tool: "skill", name: "review-guide", status: "success" },
              { tool: "mcp", name: "sample.lookup", status: "success" },
            ]);
            expect(history.body).not.toMatch(/优先检查数据丢失|coordinates agents|127\.0\.0\.1/);
            expect(raw).not.toMatch(/"name":"(Bash|Read|Write|mcp__navi__save_file)"/);
          } else {
            expect(workList.parse(snapshot.json())).toMatchObject({
              running: false,
              entries: [{ path: "amount.js", bytes: 5, text: true, kind: "file" }],
            });
            expect(result.plan).toEqual([
              { title: "检查数据", status: "completed" },
              { title: "验证结果", status: "completed" },
            ]);
            expect(history.body).not.toContain("private-form");
            expect(raw).toContain("mcp__shell__bash");
            expect(raw).not.toMatch(/mcp__sample__lookup|review-guide/);
            expect(requests.some((r) => r.includes("toolu_bash") && r.includes("5050"))).toBe(true);
            expect(result.steps).toContainEqual(
              expect.objectContaining({
                tool: "bash",
                planItem: "检查数据",
                status: "success",
                command: expect.stringContaining("seq 1 100"),
                exitCode: 0,
                stdout: "5050\n",
                changesTotal: 1,
                changes: [{ name: "amount.js", kind: "created" }],
              }),
            );
            expect(result.steps).toContainEqual(
              expect.objectContaining({
                tool: "save",
                status: "success",
                name: "amount.js",
                characters: 5,
              }),
            );
            expect(requests.join("")).not.toContain("changesTotal");
            expect(history.body).not.toContain("toolu_bash");
            expect(raw).toContain("sourcePath");
            expect(result.files[0].name).toBe("amount.js");
            const saved = await app.inject(
              `/v1/sessions/${first.sessionId}/files/${result.files[0].id}`,
            );
            expect(saved.body).toBe("5050\n");
            expect(saved.headers["content-type"]).toBe("application/octet-stream");
          }
          if (i === 0) expect(raw).not.toContain("mcp__navi__save_file");
          else expect(raw).toContain("mcp__navi__save_file");
        }
        if (defaults?.length !== 2) throw new Error("Missing default variants");
        for (const [i, model] of defaults.entries()) {
          const text = i === 0 ? "/review-guide default-check-0" : `default-check-${i}`;
          const result = run.parse(
            (
              await app.inject({
                method: "POST",
                url: "/v1/runs",
                headers: { "idempotency-key": randomUUID() },
                payload: { ref: model.ref, text },
              })
            ).json(),
          );
          const lease = await store.claim(result.id);
          if (!lease) throw new Error("Missing lease");
          expect((await store.loadInput(lease))?.target).toEqual(model);
          await execute(lease, app.log);
          const completed = run
            .array()
            .parse((await app.inject(`/v1/sessions/${result.sessionId}/runs`)).json())[0];
          expect(completed).toMatchObject({ status: "SUCCEEDED", runtimeId: nodes[i]?.runtimeId });
          const empty = await app.inject(`/v1/sessions/${result.sessionId}/workspace`);
          if (i === 0) expect(empty.statusCode).toBe(404);
          else expect(workList.parse(empty.json())).toMatchObject({ running: false, entries: [] });
          const request = requests.find((raw) => raw.includes(text));
          expect(request).toBeDefined();
          expect(request?.includes("mcp__shell__bash")).toBe(i === 1);
          expect(request?.includes("优先检查数据丢失")).toBe(i === 0);
          expect(request?.includes("mcp__sample__lookup")).toBe(true);
          if (i === 0) {
            expect(model.extensions?.skills?.[0].name).toBe("review-guide");
            expect(completed.steps).toMatchObject([
              { tool: "skill", name: "review-guide", status: "success" },
            ]);
          }
        }
        for (const choice of ["approve", "reject", "stop"]) {
          const offset = requests.length;
          const result = run.parse(
            (
              await app.inject({
                method: "POST",
                url: "/v1/runs",
                headers: { "idempotency-key": randomUUID() },
                payload: { ref: defaults[1].ref, text: `discovery-regression ${choice}` },
              })
            ).json(),
          );
          const lease = await store.claim(result.id);
          if (!lease) throw new Error("Missing lease");
          const task = execute(lease, app.log);
          const reload = async () =>
            run
              .array()
              .parse((await app.inject(`/v1/sessions/${result.sessionId}/runs`)).json())[0];
          const pending = async () =>
            (await reload()).steps.find((s) => s.approval?.status === "pending");
          await expect
            .poll(pending, { timeout: 12000 })
            .toMatchObject({ tool: "mcp", name: "sample.lookup", approval: { fields: ["term"] } });
          const id = (await pending())?.id;
          const decide = (allow: boolean) =>
            app.inject({
              method: "POST",
              url: `/v1/runs/${result.id}/approval`,
              payload: { id, allow },
            });
          expect(requests[offset]).toContain("ToolSearch");
          expect(requests[offset]).not.toContain("local Navi glossary");
          expect(requests[offset + 1]).toContain("local Navi glossary");
          expect(requests.slice(offset).join("")).not.toContain("coordinates agents");
          if (choice === "stop") {
            await app.inject({ method: "POST", url: `/v1/runs/${result.id}/cancel` });
          } else {
            expect((await decide(choice === "approve")).statusCode).toBe(204);
          }
          expect((await decide(choice !== "approve")).statusCode).toBe(409);
          await task;
          const receipt = await app.inject(`/v1/runs/${result.id}/approval/${id}`);
          if (choice === "stop") expect(receipt.statusCode).toBe(404);
          else {
            expect(receipt.json()).toMatchObject({
              runId: result.id,
              id,
              allow: choice === "approve",
            });
            expect((await decide(choice === "approve")).statusCode).toBe(204);
          }
          const completed = await reload();
          if (choice === "stop") expect(completed.status).toBe("CANCELLED");
          else
            expect(completed.steps).toMatchObject([
              { tool: "search", status: "success" },
              {
                tool: "mcp",
                approval: { status: choice === "approve" ? "approved" : "denied" },
                status: choice === "approve" ? "success" : "failed",
              },
            ]);
          expect(requests.slice(offset).join("").includes("coordinates agents")).toBe(
            choice === "approve",
          );
        }
        const version = target?.extensions?.skills?.[0].version;
        const service = target?.extensions?.mcp?.[0].version;
        if (!version || !service || !target) throw new Error("Missing capability versions");
        const check = { ref: target.ref, version: service };
        const probeMcp = (payload: object) =>
          app.inject({ method: "POST", url: "/v1/capabilities/check", payload });
        expect((await probeMcp(check)).json()).toMatchObject({
          connected: true,
          definitionBytes: expect.any(Number),
          inputs: [{ name: "lookup", parameters: [{ name: "term", required: true }] }],
        });
        expect((await probeMcp({ ...check, url: "https://example.org" })).statusCode).toBe(400);
        expect((await probeMcp({ ...check, version: "0".repeat(64) })).statusCode).toBe(404);
        const activity = await app.inject("/v1/capabilities/activity");
        expect(activity.statusCode).toBe(200);
        expect(activity.body).toContain("sample.lookup");
        expect(activity.body).not.toMatch(
          /private-role|coordinates agents|stdout|stderr|command|amount.js/,
        );
        const source = {
          repo: "local",
          assets: [{ path: "references/check.md", content: "bundle secret reference" }],
          path: "SKILL.md",
          content: "---\nname: local-check\ndescription: Offline\n---\nVerify locally",
        };
        const sendSkill = (action: string, payload: object) =>
          app.inject({ method: "POST", url: `/v1/skills/${action}`, payload });
        const preview = (await sendSkill("preview", source)).json();
        expect(preview.commit).toHaveLength(64);
        const install = { ...preview, previous: null };
        expect(
          (await sendSkill("install", { ...install, content: `${preview.content}changed` }))
            .statusCode,
        ).toBe(422);
        const installed = await sendSkill("install", install);
        expect(installed.statusCode).toBe(200);
        expect(installed.json()).toMatchObject({ hasAssets: true });
        expect(installed.body).not.toContain("Verify locally");
        const invoke = run.parse(
          (
            await app.inject({
              method: "POST",
              url: "/v1/runs",
              headers: { "idempotency-key": randomUUID() },
              payload: { ref: target.ref, text: "/local-check package-regression" },
            })
          ).json(),
        );
        const localLease = await store.claim(invoke.id);
        if (!localLease) throw new Error("Missing local lease");
        await execute(localLease, app.log);
        expect(requests.at(-1)).toContain("Verify locally");
        const packageRequests = requests.filter((r) => r.includes("package-regression"));
        expect(packageRequests[0]).toContain("references/check.md");
        expect(packageRequests[0]).toContain("mcp__skills__read_asset");
        expect(packageRequests[0]).not.toContain("bundle secret reference");
        expect(packageRequests.at(-1)).toContain("bundle secret reference");
        expect((await app.inject("/v1/skills")).body).not.toContain("bundle secret reference");
        const toggle = (enabled: boolean) =>
          app.inject({
            method: "PUT",
            url: "/v1/capabilities/skill",
            payload: { version, enabled },
          });
        try {
          expect((await toggle(false)).statusCode).toBe(200);
          expect(await store.disabledSkills({ tenantId: "other", ownerId: "local" })).toEqual([]);
          expect(await store.disabledSkills({ tenantId: "local", ownerId: "other" })).toEqual([]);
          expect((await app.inject("/v1/capabilities")).json().disabledSkills).toContain(version);
          const result = run.parse(
            (
              await app.inject({
                method: "POST",
                url: "/v1/runs",
                headers: { "idempotency-key": randomUUID() },
                payload: { ref: target.ref, text: "/review-guide disabled-check" },
              })
            ).json(),
          );
          const lease = await store.claim(result.id);
          if (!lease) throw new Error("Missing lease");
          expect((await store.loadInput(lease))?.disabledSkills).toEqual([version]);
          await execute(lease, app.log);
          const disabledRequest = requests.find((r) => r.includes("disabled-check"));
          expect(disabledRequest).toContain("mcp__sample__lookup");
          expect(disabledRequest).not.toContain("mcp__skills__read_asset");
          expect(disabledRequest).not.toMatch(/优先检查数据丢失|评审变更或技术方案|"name":"Skill"/);
        } finally {
          expect((await toggle(true)).statusCode).toBe(200);
        }
        expect((await app.inject("/v1/capabilities")).json().disabledSkills).toBeUndefined();
        // Stop after the control plane has acknowledged the write, before publishing.
        const start = async (text: string, id?: string) => {
          const response = await app.inject({
            method: "POST",
            url: id ? `/v1/sessions/${id}/runs` : "/v1/runs",
            headers: { "idempotency-key": randomUUID() },
            payload: id ? { text } : { text, ref: agents[1].ref },
          });
          const data = run.parse(response.json());
          const lease = await store.claim(data.id);
          if (!lease) throw new Error("Missing lease");
          return { data, lease };
        };
        // Send while the provider is still streaming the first model response.
        const steer = await start("steer-file-request");
        const item = { id: randomUUID(), text: "serve-only-the-corrected-format" };
        let resume = () => {};
        hold = new Promise<void>((resolve) => {
          resume = resolve;
        });
        const active = execute(steer.lease, app.log);
        const readSteered = async () =>
          run
            .array()
            .parse((await app.inject(`/v1/sessions/${steer.data.sessionId}/runs`)).json())[0];
        try {
          await expect
            .poll(() => requests.some((raw) => raw.includes(steer.data.text)), { timeout: 10000 })
            .toBe(true);
          const post = () =>
            app.inject({ method: "POST", url: `/v1/runs/${steer.data.id}/steer`, payload: item });
          expect((await post()).statusCode).toBe(200);
          expect((await post()).statusCode).toBe(200);
          await expect
            .poll(async () => (await readSteered()).steering[0]?.status, { timeout: 6000 })
            .toBe("accepted");
        } finally {
          resume();
          await active;
        }
        const completedRun = await readSteered();
        expect(completedRun).toMatchObject({
          status: "SUCCEEDED",
          steering: [{ ...item, status: "applied" }],
        });
        const calls = requests.filter((raw) => raw.includes(steer.data.text));
        expect(calls).toHaveLength(2);
        expect(calls[1].split(item.text)).toHaveLength(2);
        const follow = await start("verify-recovery", steer.data.sessionId);
        expect((await store.loadInput(follow.lease))?.history?.turns[0].appliedSteering).toEqual([
          item.text,
        ]);
        await store.finish(follow.lease, "INTERRUPTED");
        const draft = await start("bash-file-request");
        let release = () => {};
        hold = new Promise<void>((resolve) => {
          release = resolve;
        });
        const running = execute(draft.lease, app.log);
        const work = `/v1/sessions/${draft.data.sessionId}/workspace`;
        const listWork = async () => workList.parse((await app.inject(work)).json());
        const readWork = (version: string, path = "amount.js") =>
          app.inject(`${work}/file?${new URLSearchParams({ version, path })}`);
        const edit = (version: string, content: string) =>
          app.inject({
            method: "PUT",
            url: `${work}/file`,
            payload: { version, path: "amount.js", content },
          });
        const history = async () =>
          run.array().parse((await app.inject(`/v1/sessions/${draft.data.sessionId}/runs`)).json());
        try {
          await expect
            .poll(async () => (await history())[0].steps[0]?.status, { timeout: 10000 })
            .toBe("success");
          const state = await listWork();
          expect(state.running).toBe(true);
          const file = await readWork(state.version);
          expect(file.body).toBe("5050\n");
          expect(file.headers["content-disposition"]).toContain("attachment;");
          expect(file.headers["content-type"]).toBe("application/octet-stream");
          expect(file.headers["x-content-type-options"]).toBe("nosniff");
          expect(file.headers["cache-control"]).toContain("no-store");
          expect((await edit(state.version, "race")).json()).toEqual({ code: "READ_ONLY" });
          await store.finish(draft.lease, "INTERRUPTED");
        } finally {
          release();
          await running;
        }
        expect((await history())[0]).toMatchObject({ status: "INTERRUPTED", files: [] });
        const state = await listWork();
        expect(state.running).toBe(false);
        expect((await readWork(state.version, "../.env")).statusCode).toBe(400);
        expect((await readWork(state.version, "missing.txt")).statusCode).toBe(404);
        const blocked = await edit(state.version, "attempted replacement");
        expect(blocked.statusCode).toBe(403);
        expect(blocked.json()).toEqual({ code: "READ_ONLY" });
        expect(await listWork()).toEqual(state);
        expect((await readWork(state.version)).body).toBe("5050\n");
        const changes = `${work}/changes/${draft.data.id}`;
        expect((await history())[0].workChanges).toBe(true);
        expect((await app.inject(changes)).json().changes).toContainEqual(
          expect.objectContaining({ path: "amount.js", kind: "added" }),
        );
        const restore = async (point: string) =>
          app.inject({
            url: `${changes}/restore`,
            method: "POST",
            payload: { point, version: (await listWork()).version },
          });
        expect((await restore("before")).statusCode).toBe(200);
        expect((await listWork()).entries).toEqual([]);
        expect((await restore("after")).statusCode).toBe(200);
        const next = await start("restore-file-request", draft.data.sessionId);
        expect((await store.loadInput(next.lease))?.workCheckpoint).toBeTruthy();
        await execute(next.lease, app.log);
        const restored = (await history()).find((r) => r.id === next.data.id);
        expect(restored?.steps.map((step) => step.tool)).toEqual(["save"]);
        const saved = restored?.steps[0];
        expect(saved?.started).toBeGreaterThanOrEqual(next.data.started);
        expect(saved?.finished).toBeGreaterThanOrEqual(saved?.started ?? Infinity);
        expect(restored?.files[0]?.name).toBe("amount.js");
        const download = await app.inject(
          `/v1/sessions/${draft.data.sessionId}/files/${restored?.files[0].id}`,
        );
        expect(download.body).toBe("5050\n");
        expect(
          requests.some((r) => r.includes("restore-file-request") && r.includes("Recovered /work")),
        ).toBe(true);

        // Assignment pins a reusable agent version independently of any chat selection.
        const postTask = async (path: string, payload: object, key = randomUUID()) =>
          app.inject({
            method: "POST",
            url: `/v1/tasks${path}`,
            headers: { "idempotency-key": key },
            payload,
          });
        const spec = {
          goal: "assignment-check",
          inputVersion: "v1",
          deliverable: "报告",
          criteria: "可核对",
          assigneeRef: agents[1].ref,
        };
        expect((await postTask("", { ...spec, assigneeRef: target?.ref })).statusCode).toBe(409);
        const key = randomUUID();
        const created = await postTask("", spec, key);
        expect(created.statusCode).toBe(200);
        const path = `/${created.json().id}`;
        const readTask = async () => {
          const response = await app.inject(`/v1/tasks${path}`);
          expect(response.body).not.toMatch(secrets);
          return response.json();
        };
        expect(await readTask()).toMatchObject({
          executor: agents[1],
          sessionId: null,
          attempts: [],
        });
        const assign = { action: "assign", revision: 0, ref: agents[0].ref };
        const actionKey = randomUUID();
        const change = () => postTask(`${path}/actions`, assign, actionKey);
        expect((await Promise.all([change(), change()])).map((r) => r.statusCode)).toEqual([
          200, 200,
        ]);
        expect((await postTask("", spec, key)).json()).toEqual(created.json());
        expect(await readTask()).toMatchObject({
          revision: 1,
          executor: agents[0],
          assignments: [{ target: agents[0] }, { target: agents[1] }],
        });
        expect((await postTask(`${path}/actions`, assign)).json().code).toBe("STALE_VERSION");
        const runTask = { action: "run", instruction: "assignment-check", revision: 1 };
        expect(
          (await postTask(`${path}/actions`, { ...runTask, ref: agents[1].ref })).json().code,
        ).toBe("ASSIGNMENT_CHANGED");
        expect((await postTask(`${path}/actions`, runTask)).statusCode).toBe(200);
        const attempt = (await readTask()).attempts[0];
        const lease = await store.claim(attempt.id);
        if (!lease) throw Error("missing assigned attempt");
        await execute(lease, app.log);
        expect(await readTask()).toMatchObject({
          status: "REVIEW",
          executor: agents[0],
          attempts: [{ runtimeId: nodes[0]?.runtimeId, status: "SUCCEEDED" }],
        });
        expect(requests.find((r) => r.includes("assignment-check"))).toContain("private-role-0");
        expect(
          (await postTask(`${path}/actions`, { ...assign, revision: 2, ref: null })).json().code,
        ).toBe("SESSION_BOUND");
        const scheduled = await postTask("", {
          ...spec,
          stages: ["执行"],
          startAt: new Date(0).toISOString(),
        });
        expect(scheduled.statusCode).toBe(200);
        const scheduledPath = `/v1/tasks/${scheduled.json().id}`;
        await Promise.all([store.tickTask(() => true), store.tickTask(() => true)]);
        const scheduledTask = (await app.inject(scheduledPath)).json();
        expect(scheduledTask).toMatchObject({
          executor: agents[1],
          count: 1,
          attempts: [{ scheduled: true }],
        });
        expect(scheduledTask.sessionId).not.toBeNull();
        const held = await store.claim(scheduledTask.attempts[0].id);
        if (!held) throw Error("missing scheduled attempt");
        expect((await store.loadInput(held))?.target).toEqual(agents[1]);
        await store.finish(held, "INTERRUPTED");
      } finally {
        await app.close();
        await store.closeStore();
      }
    } finally {
      vi.unstubAllEnvs();
      for (const socket of reservations) if (socket.listening) socket.close();
      await Promise.all(
        children.map(async (child) => {
          if (child.exitCode !== null || child.signalCode !== null) return;
          const exited = once(child, "exit");
          child.kill("SIGKILL");
          await exited;
        }),
      );
      mcp.close();
      server.closeAllConnections();
      server.close();
      await rm(root, { force: true, recursive: true });
    }
  },
  45000,
);
