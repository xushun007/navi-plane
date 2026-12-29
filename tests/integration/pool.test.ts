import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { glob, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { createServer as httpServer } from "node:http";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { gunzipSync } from "node:zlib";
import { expect, it } from "vitest";
import { capabilities, htmlVersions, run, session } from "../../packages/protocol/src/index.ts";
import { messagesFixture } from "../fixtures/messages.ts";

async function port(server: Server = createServer()) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("No port");
  return addr.port;
}
async function stop(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const closed = once(child, "exit");
  child.kill("SIGKILL");
  await closed;
}
// Bind the probe to the cwd recorded by the actual SDK for this turn.
// Resolve symlinked temp roots (e.g. /tmp on macOS) before comparing.
async function markerPath(root: string, id: string, prompt: string) {
  const home = join(root, id);
  const attempts = await realpath(join(home, "attempts"));
  for await (const file of glob("snapshots/*/.claude/projects/*/*.jsonl", { cwd: home })) {
    const transcript = await readFile(join(home, file), "utf8");
    for (const line of transcript.split("\n")) {
      if (!line.includes(prompt)) continue;
      const entry: unknown = JSON.parse(line);
      if (!entry || typeof entry !== "object" || !("type" in entry) || entry.type !== "user")
        continue;
      if (!("cwd" in entry) || typeof entry.cwd !== "string") throw new Error("Missing SDK cwd");
      expect(entry.cwd.startsWith(`${attempts}/run-`)).toBe(true);
      expect(entry.cwd.endsWith("/workspace")).toBe(true);
      return join(home, "snapshots", file.split("/")[1], "workspace", "marker.txt");
    }
  }
  throw new Error("Missing SDK turn in session transcripts");
}

it.skipIf(!process.env.NAVI_TEST_DATABASE_URL)(
  "isolates concurrent workspaces and resumes SDK history and files on a survivor",
  async () => {
    const gate = new AbortController();
    const { server, requests } = messagesFixture(async (index) => {
      if (index < 2 && !gate.signal.aborted) await once(gate.signal, "abort");
    });
    const dir = await mkdtemp(join(tmpdir(), "navi-pool-"));
    const children: ChildProcess[] = [];
    const exported: string[] = [];
    let logs = "";
    const collector = httpServer(async (req, res) => {
      res.setHeader("content-type", "application/json");
      if (req.url?.startsWith("/api/public/projects"))
        return res.end(JSON.stringify({ data: [{ id: "test-project" }] }));
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = Buffer.concat(chunks);
      exported.push(
        (req.headers["content-encoding"] === "gzip" ? gunzipSync(body) : body).toString(),
      );
      res.end("{}");
    });
    const langfuseUrl = `http://127.0.0.1:${await port(collector)}`;
    const reservations = [createServer(), createServer(), createServer()];
    const [a, b, c] = await Promise.all(reservations.map(port));
    const base = `http://127.0.0.1:${c}/v1`;
    const env = {
      PATH: process.env.PATH,
      HOME: dir,
      AGENT_TOKEN: crypto.randomUUID(),
      NAVI_DATA_DIR: dir,
      NAVI_USERS: "",
      MODEL_NAME: "deepseek-flash",
      MODEL_API_KEY: "fixture-only",
      MODEL_BASE_URL: `http://127.0.0.1:${await port(server)}`,
      LANGFUSE_BASE_URL: langfuseUrl,
      LANGFUSE_PUBLIC_KEY: "pk-lf-test",
      LANGFUSE_SECRET_KEY: "sk-lf-test",
      LANGFUSE_CAPTURE_CONTENT: "false",
    };
    function start(app: string, config: Record<string, string>) {
      const child = spawn(process.execPath, ["--import", "tsx", `apps/${app}/src/index.ts`], {
        env: { ...env, ...config },
        stdio: ["ignore", "pipe", "pipe"],
      });
      child.stdout?.on("data", (chunk) => {
        logs += chunk;
      });
      child.stderr?.on("data", (chunk) => {
        logs += chunk;
      });
      children.push(child);
      return child;
    }
    async function api(path: string, data?: unknown, key = crypto.randomUUID()): Promise<unknown> {
      const res = await fetch(
        base + path,
        data === undefined
          ? {}
          : {
              method: "POST",
              headers: {
                "content-type": "application/json",
                "idempotency-key": key,
              },
              body: JSON.stringify(data),
            },
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    }
    async function turn(id: string, text: string) {
      const path = `/sessions/${id}/runs`;
      const submitted = run.parse(await api(path, { text }));
      for (let i = 0; i < 150; i++) {
        const item = run
          .array()
          .parse(await api(path))
          .find((r) => r.id === submitted.id);
        if (item && item.status !== "RUNNING") {
          expect(item.status).toBe("SUCCEEDED");
          return item;
        }
        await wait(100);
      }
      throw new Error("Run timeout");
    }
    try {
      for (const s of reservations) s.close();
      const agents = [a, b].map((p) =>
        start("agent-server", { AGENT_PORT: String(p), AGENT_CAPACITY: "1" }),
      );
      start("control-plane", {
        CONTROL_PORT: String(c),
        DATABASE_URL: process.env.NAVI_TEST_DATABASE_URL ?? "",
        AGENT_URLS: [a, b].map((p) => `http://127.0.0.1:${p}`).join(","),
      });
      await expect
        .poll(() => api("/runtimes").catch(() => null), { timeout: 10000 })
        .toMatchObject([{ healthy: true }, { healthy: true }]);
      const nodes = await api("/runtimes");
      const target = capabilities.parse(await api("/capabilities")).target;
      if (!target) throw new Error("Missing fixture model");
      const create = async () => session.parse(await api("/sessions", { ref: target.ref })).id;
      const [one, two] = await Promise.all([create(), create()]);
      // Hold both SDK requests while the test writes into their live workspaces.
      // The model has no arbitrary filesystem tool.
      async function seed() {
        try {
          await expect.poll(() => requests.length, { timeout: 10000 }).toBe(2);
          await Promise.all(
            [one, two].map(async (id) => {
              const attempts = join(dir, id, "attempts");
              const entries = await readdir(attempts);
              expect(entries).toHaveLength(1);
              await writeFile(join(attempts, entries[0], "workspace", "marker.txt"), id, {
                flag: "wx",
              });
            }),
          );
        } finally {
          gate.abort();
        }
      }
      const [left, right] = await Promise.all([
        turn(one, "alpha-731"),
        turn(two, "bravo-429"),
        seed(),
      ]);
      expect(left.runtimeId).toBeTruthy();
      expect(right.runtimeId).not.toBe(left.runtimeId);
      const [leftFile, rightFile] = await Promise.all([
        markerPath(dir, one, "alpha-731"),
        markerPath(dir, two, "bravo-429"),
      ]);
      expect(await readFile(leftFile, "utf8")).toBe(one);
      expect(await readFile(rightFile, "utf8")).toBe(two);
      const lost = Array.isArray(nodes)
        ? nodes.findIndex((n) => n.runtimeId === left.runtimeId)
        : -1;
      expect(lost).toBeGreaterThanOrEqual(0);
      await stop(agents[lost]);
      expect(await api("/runtimes")).toContainEqual(
        expect.objectContaining({ healthy: false, slot: lost + 1 }),
      );
      const next = await turn(one, "continue-932");
      expect(next.runtimeId).toBe(right.runtimeId);
      const body = requests.find((raw) => raw.includes("continue-932"));
      expect(body).toContain("alpha-731");
      expect(body).not.toContain("bravo-429");
      const resumedFile = await markerPath(dir, one, "continue-932");
      expect(resumedFile).not.toBe(leftFile);
      expect(body).not.toContain("Historical context from this conversation");
      expect(await readFile(resumedFile, "utf8")).toBe(one);
      expect(await readFile(rightFile, "utf8")).toBe(two);

      await stop(agents[1 - lost]);
      const path = `/sessions/${one}/runs`;
      const queued = run.parse(await api(path, { text: "after-outage" }));
      await wait(500);
      const latest = async () =>
        run
          .array()
          .parse(await api(path))
          .at(-1);
      expect(await latest()).toMatchObject({ id: queued.id, status: "RUNNING", runtimeId: null });
      const recoveredAgent = start("agent-server", { AGENT_PORT: String(a), AGENT_CAPACITY: "1" });
      await expect
        .poll(latest, { timeout: 12000 })
        .toMatchObject({ id: queued.id, status: "SUCCEEDED" });
      const restored = await latest();
      expect(restored?.runtimeId).toBeTruthy();
      expect([left.runtimeId, right.runtimeId]).not.toContain(restored?.runtimeId);
      expect(requests.filter((raw) => raw.includes("after-outage"))).toHaveLength(1);

      const key = crypto.randomUUID();
      const post = async () =>
        run.parse(await api("/runs", { ref: target.ref, text: "same-first-712" }, key));
      const [first, ...replays] = await Promise.all(Array.from({ length: 6 }, post));
      for (const result of replays)
        expect(result).toMatchObject({ id: first.id, sessionId: first.sessionId });
      await expect
        .poll(post, { timeout: 10000 })
        .toMatchObject({ id: first.id, status: "SUCCEEDED" });
      expect(await api(`/sessions/${first.sessionId}/runs`)).toHaveLength(1);
      expect(requests.filter((raw) => raw.includes("same-first-712"))).toHaveLength(1);
      const withTool = await turn(one, "file-request");
      const traceId = withTool.trace?.id;
      if (!traceId) throw new Error("Trace ID missing");
      const link = await fetch(`${base}/runs/${withTool.id}/trace`, { redirect: "manual" });
      expect(link.status).toBe(302);
      expect(link.headers.get("location")).toBe(
        `${langfuseUrl}/project/test-project/traces/${traceId}`,
      );
      type Span = { name: string; traceId: string };
      type Export = { resourceSpans: { scopeSpans: { spans: Span[] }[] }[] };
      const forRun = () =>
        exported
          .flatMap((body) => {
            const payload: Export = JSON.parse(body);
            return payload.resourceSpans.flatMap((resource) =>
              resource.scopeSpans.flatMap((scope) => scope.spans),
            );
          })
          .filter((span) => span.traceId === traceId);
      await expect
        .poll(() => forRun().some((span) => span.name === "navi.run"), { timeout: 8000 })
        .toBe(true);
      const spans = forRun();
      const calls = spans.filter((span) => span.name === "claude-agent-sdk");
      expect(calls).toHaveLength(2);
      expect(spans.filter((span) => span.name === "save")).toHaveLength(1);
      const recorded = logs
        .split("\n")
        .filter((line) => line.startsWith("{"))
        .map((line) => JSON.parse(line))
        .filter((row) => row.runId === withTool.id);
      for (const service of ["agent-server", "control-plane"]) {
        expect(recorded).toContainEqual(
          expect.objectContaining({
            service,
            sessionId: one,
            runtimeId: withTool.runtimeId,
            traceId,
          }),
        );
      }
      const html = await turn(two, "html-file-request");
      expect(requests.find((raw) => raw.includes("html-file-request"))).toContain(
        "self-contained .html",
      );
      const output = html.files.find((file) => file.kind === "output");
      if (!output) throw new Error("HTML output missing from persisted history");
      expect(output.name).toBe("report.html");
      const download = (id: string) => fetch(`${base}/sessions/${id}/files/${output.id}`);
      const file = await download(two);
      expect(file.headers.get("content-type")).toBe("application/octet-stream");
      expect(file.headers.get("content-disposition")).toContain("attachment");
      expect(file.headers.get("x-content-type-options")).toBe("nosniff");
      expect(await file.text()).toBe("<!doctype html><h1>月报 42</h1>");
      expect((await download(one)).status).toBe(404);
      const versions = (id: string) => `${base}/sessions/${id}/files/${output.id}/versions`;
      const edit = (content: string, baseId = output.id, id = two) =>
        fetch(versions(id), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ baseId, content }),
        });
      expect((await fetch(versions(one))).status).toBe(404);
      expect((await edit("private", output.id, one)).status).toBe(403);
      const attempts = await Promise.all([edit("<p>版本甲</p>"), edit("<p>版本乙</p>")]);
      expect(attempts.map((r) => r.status)).toEqual([403, 403]);
      const revisions = htmlVersions.parse(await (await fetch(versions(two))).json());
      expect(revisions).toEqual([output]);
      expect(await (await download(two)).text()).toBe("<!doctype html><h1>月报 42</h1>");
      // A healthy runtime with the same model can still have a different data mount.
      await stop(recoveredAgent);
      start("agent-server", {
        AGENT_PORT: String(b),
        AGENT_CAPACITY: "1",
        NAVI_DATA_DIR: join(dir, "isolated"),
      });
      const health = () => api("/runtimes");
      await expect
        .poll(health, { timeout: 10000 })
        .toMatchObject([{ healthy: false }, { healthy: true }]);
      const before = requests.length;
      const missing = run.parse(await api(path, { text: "missing-mount" }));
      await expect.poll(latest, { timeout: 10000 }).toMatchObject({
        id: missing.id,
        status: "FAILED",
        failure: "workspace_missing",
        runtimeId: null,
        answer: "",
      });
      expect(requests).toHaveLength(before);

      // Restore one eligible runtime and explicitly submit the next turn.
      start("agent-server", { AGENT_PORT: String(a), AGENT_CAPACITY: "1" });
      await expect
        .poll(health, { timeout: 10000 })
        .toMatchObject([{ healthy: true }, { healthy: true }]);
      const runtimes = await health();
      const resumed = await turn(one, "resume-after-remount");
      expect(runtimes).toMatchObject([{ runtimeId: resumed.runtimeId }, { healthy: true }]);
      expect(requests).toHaveLength(before + 1);
      expect(await readFile(await markerPath(dir, one, "resume-after-remount"), "utf8")).toBe(one);
      for (const secret of [
        env.AGENT_TOKEN,
        env.MODEL_API_KEY,
        env.LANGFUSE_SECRET_KEY,
        "file-request",
        "provider-summary",
        "report.md",
        "report.html",
      ]) {
        expect((logs + exported.join("")).includes(secret)).toBe(false);
      }
    } finally {
      gate.abort();
      collector.closeAllConnections();
      collector.close();
      await Promise.all(children.map(stop));
      server.closeAllConnections();
      server.close();
      await rm(dir, { recursive: true, force: true });
    }
  },
  60000,
);
