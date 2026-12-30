import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { chmod, mkdtemp, readdir, rename, rm } from "node:fs/promises";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import postgres from "postgres";
import { expect, it } from "vitest";
import { capabilities, run, session } from "../../packages/protocol/src/index.ts";
import { messagesFixture } from "../fixtures/messages.ts";

async function port(server: Server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No local port");
  return address.port;
}

async function kill(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, "exit");
  child.kill("SIGKILL");
  await exited;
}

function messages(raw: string) {
  const body: unknown = JSON.parse(raw);
  if (!body || typeof body !== "object" || !("messages" in body) || !Array.isArray(body.messages))
    throw new Error("Missing Messages payload");
  return JSON.stringify(body.messages);
}

it.skipIf(!process.env.NAVI_TEST_DATABASE_URL)(
  "restores an interrupted first prompt exactly once and resumes the next successful SDK turn",
  async () => {
    const database = process.env.NAVI_TEST_DATABASE_URL;
    if (!database) throw new Error("Use a dedicated PostgreSQL test database");
    const root = await mkdtemp(join(tmpdir(), "navi-context-"));
    const children: ChildProcess[] = [];
    // Hold the first response after message_start so the agent dies during a real model call.
    const gate = new AbortController();
    const stall = new AbortController();
    const { server, requests } = messagesFixture(async (index) => {
      if (index === 0) await once(gate.signal, "abort");
      if (index === 3 && !stall.signal.aborted) await once(stall.signal, "abort");
    });
    const reservations = [createServer(), createServer()];
    try {
      const [agent, control] = await Promise.all(reservations.map(port));
      const base = `http://127.0.0.1:${control}/v1`;
      const env = {
        PATH: process.env.PATH,
        HOME: root,
        NAVI_DATA_DIR: root,
        NAVI_USERS: "",
        AGENT_TOKEN: randomUUID(),
        LANGFUSE_BASE_URL: "",
        LANGFUSE_PUBLIC_KEY: "",
        LANGFUSE_SECRET_KEY: "",
        MODEL_API_KEY: "fixture-only",
        MODEL_NAME: "deepseek-flash",
        MODEL_BASE_URL: `http://127.0.0.1:${await port(server)}`,
        LOG_LEVEL: "silent",
      };
      function start(app: "agent-server" | "control-plane", settings: Record<string, string>) {
        const child = spawn(process.execPath, ["--import", "tsx", `apps/${app}/src/index.ts`], {
          env: { ...env, ...settings },
          stdio: "inherit",
        });
        children.push(child);
        return child;
      }
      async function api(path: string, data?: object): Promise<unknown> {
        const res = await fetch(
          base + path,
          data
            ? {
                method: "POST",
                headers: { "content-type": "application/json", "idempotency-key": randomUUID() },
                body: JSON.stringify(data),
              }
            : {},
        );
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      }
      const ready = () =>
        expect
          .poll(() => api("/runtimes").catch(() => null), { timeout: 10000 })
          .toMatchObject([{ healthy: true }]);
      for (const socket of reservations) socket.close();
      const startAgent = () => start("agent-server", { AGENT_PORT: String(agent) });
      const original = startAgent();
      start("control-plane", {
        DATABASE_URL: database,
        RUN_IDLE_TIMEOUT_MS: "5000",
        RUN_TOTAL_TIMEOUT_MS: "0",
        CONTROL_PORT: String(control),
        AGENT_URL: `http://127.0.0.1:${agent}`,
      });
      await ready();
      const target = capabilities.parse(await api("/capabilities")).target;
      if (!target) throw new Error("Missing local model");
      const prompt = `请记住项目编号 ${randomUUID()}`;
      const first = run.parse(await api("/runs", { ref: target.ref, text: prompt }));
      const path = `/sessions/${first.sessionId}/runs`;
      const status = (id: string, expected: "SUCCEEDED" | "INTERRUPTED" | "FAILED") =>
        expect
          .poll(
            async () =>
              run
                .array()
                .parse(await api(path))
                .find((r) => r.id === id)?.status,
            { timeout: 15000 },
          )
          .toBe(expected);
      await expect.poll(() => requests.length, { timeout: 10000 }).toBe(1);
      expect(messages(requests[0])).toContain(prompt);
      await kill(original);
      gate.abort();
      await status(first.id, "INTERRUPTED");
      startAgent();
      await ready();
      const second = run.parse(await api(path, { text: "继续" }));
      await status(second.id, "SUCCEEDED");
      const third = run.parse(await api(path, { text: "复述项目编号" }));
      await status(third.id, "SUCCEEDED");

      expect(requests).toHaveLength(3);
      const continued = messages(requests[1]);
      const resumed = messages(requests[2]);
      expect(continued).toContain("继续");
      expect(resumed).toContain("hello world");
      expect(resumed).toContain("复述项目编号");
      expect.soft(continued.split(prompt).length - 1, "recovered prompt count").toBe(1);
      expect.soft(resumed.split(prompt).length - 1, "native resume prompt count").toBe(1);

      // Stall an intermediate turn to exercise the real HTTP idle timer and resume.
      const middle = randomUUID();
      const stalled = run.parse(await api(path, { text: middle }));
      await status(stalled.id, "INTERRUPTED");
      stall.abort();
      const history = run.array().parse(await api(path));
      expect(history[1].context).toMatchObject({
        source: "postgres",
        recoveredTurns: 1,
        lastInputTokens: 10,
        modelProgress: { calls: 1, input: 10, output: 2, read: 0, write: 0, limitHits: 0 },
      });
      expect(history[2].context).toMatchObject({
        source: "sdk",
        recoveredTurns: 0,
        modelProgress: { calls: 1 },
      });
      expect(history.at(-1)?.context?.modelProgress).toBeUndefined();
      expect(history.at(-1)?.failure).toBe("idle_timeout");
      const next = run.parse(await api(path, { text: "接上刚才的消息" }));
      await status(next.id, "SUCCEEDED");
      expect(requests).toHaveLength(5);
      const context = messages(requests[4]);
      expect(context.split(middle)).toHaveLength(2);
      expect(context.split(prompt)).toHaveLength(2);
      expect(context).toContain("复述项目编号");
      expect(context).toContain("idle_timeout");

      // Remove just the isolated fixture's SDK records to test database-only recovery.
      const snapshots = join(root, first.sessionId, "snapshots");
      const versions = await readdir(snapshots);
      expect(versions.length).toBeGreaterThan(0);
      for (const version of versions) {
        await rm(join(snapshots, version, ".claude", "projects"), { recursive: true, force: true });
      }
      const recovered = run.parse(await api(path, { text: "历史还在吗" }));
      await status(recovered.id, "SUCCEEDED");
      expect(requests).toHaveLength(6);
      const rebuilt = messages(requests[5]);
      expect(rebuilt.split(prompt)).toHaveLength(2);
      expect(rebuilt.split(middle)).toHaveLength(2);
      expect(rebuilt).toContain("hello world");
      expect(rebuilt).not.toContain("provider-summary");
      const updated = run.array().parse(await api(path));
      expect(updated[4].context).toMatchObject({ source: "sdk+postgres", missingTurns: 1 });
      expect(updated[5].context).toMatchObject({
        source: "postgres",
        transcriptMissing: true,
        recoveredTurns: 5,
      });
      const replay = await fetch(`${base}/runs/${recovered.id}/events`);
      expect(await replay.text()).toContain('"transcriptMissing":true');
      const long = run.parse(await api(path, { text: "long-stream-regression" }));
      await status(long.id, "SUCCEEDED");
      const completed = run
        .array()
        .parse(await api(path))
        .at(-1);
      expect(completed?.thinking?.text).toHaveLength(128010);
      expect(completed?.answer).toBe("hello world");
      expect(completed?.context).toMatchObject({
        queueMs: expect.any(Number),
        historyReadMs: expect.any(Number),
        modelFirstEventMs: expect.any(Number),
        workspacePrepareMs: expect.any(Number),
        contextRestoreMs: expect.any(Number),
        harnessInitMs: expect.any(Number),
      });
      expect(completed?.context?.firstOutputMs).toBeGreaterThanOrEqual(0);
      const review = run.parse(await api(path, { text: "review-record-request" }));
      await status(review.id, "SUCCEEDED");
      const reviewed = run
        .array()
        .parse(await api(path))
        .at(-1);
      expect(reviewed?.steps).toContainEqual(
        expect.objectContaining({ tool: "review", status: "success" }),
      );
      expect(requests.at(-1)).toContain("publishedFiles");
      expect(requests.at(-1)).toContain("idle_timeout");
      // A missing workspace must not silently start a new history or call the model.
      const calls = requests.length;
      const offline = join(root, "offline");
      await rename(snapshots, offline);
      const missing = run.parse(await api(path, { text: "workspace missing" }));
      await status(missing.id, "FAILED");
      expect(requests).toHaveLength(calls);
      const failed = run
        .array()
        .parse(await api(path))
        .at(-1);
      expect(failed).toMatchObject({ failure: "workspace_missing", answer: "", runtimeId: null });
      const events = await (await fetch(`${base}/runs/${missing.id}/events`)).text();
      expect(events).toContain('"failure":"workspace_missing"');
      expect(events).not.toContain(root);
      // Even with the data present, an unsafe directory must not be used.
      await expect(readdir(snapshots)).rejects.toMatchObject({ code: "ENOENT" });
      await rename(offline, snapshots);
      await chmod(snapshots, 0o777);
      const invalid = run.parse(await api(path, { text: "unsafe workspace" }));
      await status(invalid.id, "FAILED");
      expect(
        run
          .array()
          .parse(await api(path))
          .at(-1)?.failure,
      ).toBe("workspace_invalid");
      expect(requests).toHaveLength(calls);
      await chmod(snapshots, 0o700);
      // Restore the same snapshots. A new user turn should resume the previous fork.
      const restored = run.parse(await api(path, { text: "resume after restore" }));
      await status(restored.id, "SUCCEEDED");
      expect(
        run
          .array()
          .parse(await api(path))
          .at(-1)?.context?.source,
      ).toBe("sdk+postgres");
      expect(messages(requests[calls])).toContain("workspace missing");

      // Seed a separate session without a native transcript. Exercise both the
      // PostgreSQL window and UTF-8 budget before the real SDK sends its request.
      const prior = session.parse(await api("/sessions", { ref: target.ref }));
      const compact = session.parse(await api("/sessions", { ref: target.ref }));
      const sql = postgres(database, { max: 1 });
      try {
        await sql`INSERT INTO runs("sessionId",request_key,text,answer,status,started,finished)
          SELECT ${prior.id}, gen_random_uuid(), 'question-'||n||'-'||repeat('问',870),
          'reply-'||n||'-'||repeat('答',CASE WHEN n=21 THEN 1460 ELSE 1800 END)||'-end-'||n||'!', 'SUCCEEDED', n, n
          FROM generate_series(1,21) n`;
        await sql`INSERT INTO runs("sessionId",request_key,text,answer,status,started,finished)
          SELECT ${compact.id}, gen_random_uuid(), 'batch-'||n,
          'start-'||n||'-'||repeat('答',350)||'middle-'||n||'!'||repeat('答',1350)||'end-'||n||'🚀',
          'SUCCEEDED', n, n FROM generate_series(1,21) n`;
      } finally {
        await sql.end();
      }
      const longPath = `/sessions/${prior.id}/runs`;
      const offset = requests.length;
      const current = run.parse(await api(longPath, { text: "final-question-after-budget" }));
      const expected = {
        source: "postgres",
        priorTurns: 21,
        recoveredTurns: 16,
        omittedTurns: 5,
        truncatedAnswers: 15,
        lastInputTokens: 10,
      };
      await expect
        .poll(
          async () =>
            run
              .array()
              .parse(await api(longPath))
              .at(-1),
          { timeout: 15000 },
        )
        .toMatchObject({
          id: current.id,
          status: "SUCCEEDED",
          context: expected,
          usage: { input: 10, output: 2 },
        });
      expect(requests).toHaveLength(offset + 1);
      const payload = messages(requests[offset]);
      for (let n = 1; n <= 21; n++) {
        expect(payload.split(`question-${n}-`).length - 1).toBe(n === 1 || n >= 7 ? 1 : 0);
        const included = n >= 17;
        expect(payload.split(`reply-${n}-`).length - 1).toBe(included ? 1 : 0);
        expect(payload.split(`-end-${n}!`).length - 1).toBe(included ? 1 : 0);
      }
      expect(payload.split("final-question-after-budget")).toHaveLength(2);
      const recoveredEvents = await fetch(`${base}/runs/${current.id}/events`);
      expect(await recoveredEvents.text()).toContain('"omittedTurns":5');
      // With shorter questions the budget fits every selected excerpt.
      const compactPath = `/sessions/${compact.id}/runs`;
      const last = run.parse(await api(compactPath, { text: "show conclusions" }));
      await expect
        .poll(
          async () =>
            run
              .array()
              .parse(await api(compactPath))
              .at(-1),
          { timeout: 15000 },
        )
        .toMatchObject({
          id: last.id,
          status: "SUCCEEDED",
          context: { recoveredTurns: 16, truncatedAnswers: 16 },
        });
      const excerpts = messages(requests[offset + 1]);
      for (const n of [1, 14, 20, 21]) {
        expect(excerpts).toContain(`start-${n}-`);
        expect(excerpts).toContain(`end-${n}🚀`);
        expect(excerpts.includes(`middle-${n}!`)).toBe(n !== 14);
      }
      expect(excerpts).not.toContain("end-6🚀");
    } finally {
      stall.abort();
      gate.abort();
      for (const socket of reservations) if (socket.listening) socket.close();
      await Promise.all(children.map(kill));
      server.close();
      server.closeAllConnections();
      await rm(root, { recursive: true, force: true });
    }
  },
  60000,
);
