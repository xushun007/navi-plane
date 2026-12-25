import { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { channel } from "node:diagnostics_channel";
import { once } from "node:events";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { describe as describeProvider } from "../../apps/agent-server/src/bootstrap/config.ts";
import { claude } from "../../apps/agent-server/src/harness/claude/claude.ts";
import type { Publication } from "../../packages/protocol/src/internal.ts";
import { messagesFixture } from "../fixtures/messages.ts";

it("reaps each SDK process and resumes the persisted session with its workspace intact", async () => {
  const { server, requests } = messagesFixture();
  const root = await mkdtemp(join(tmpdir(), "navi-idle-"));
  const sessionId = randomUUID();
  const children = channel("child_process");
  const live = new Set<ChildProcess>();
  let launches = 0;
  function observe(message: unknown) {
    if (!message || typeof message !== "object" || !("process" in message)) return;
    const child = message.process;
    if (!(child instanceof ChildProcess)) return;
    child.once("spawn", () => {
      if (!child.spawnargs.includes("stream-json")) return;
      launches++;
      live.add(child);
      child.once("close", () => live.delete(child));
    });
  }

  vi.stubEnv("NAVI_DATA_DIR", root);
  children.subscribe(observe);
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing fixture port");
    const provider = {
      key: "fixture-only",
      baseURL: `http://127.0.0.1:${address.port}`,
      model: "deepseek-flash",
    };
    const target = describeProvider(provider);
    async function turn(text: string, prior: Publication | null) {
      const before = launches;
      const input = {
        sessionId,
        text,
        ...(prior ?? { workspaceVersion: null, harnessState: null }),
        target,
      };
      let publication: Publication | null = null;
      for await (const event of claude(input, new AbortController(), provider)) {
        if (!prior && event.type === "context") {
          const [attempt] = await readdir(join(root, sessionId, "attempts"));
          await writeFile(
            join(root, sessionId, "attempts", attempt, "workspace", "marker.txt"),
            sessionId,
          );
        }
        if (event.type === "done") publication = event.publication;
      }
      expect(launches).toBe(before + 1);
      await expect.poll(() => live.size, { timeout: 5000 }).toBe(0);
      if (!publication) throw new Error("Missing SDK session");
      return publication;
    }
    const base = join(root, sessionId);
    const marker = (id: string) => join(base, "snapshots", id, "workspace", "marker.txt");
    const first = await turn("remember-916", null);
    expect(await readFile(marker(first.workspaceVersion), "utf8")).toBe(sessionId);
    // Stop consuming mid-turn. The next Run must resume the last published transcript.
    const interrupted = { sessionId, text: "unpublished-274", ...first, target };
    let stopped = false;
    for await (const event of claude(interrupted, new AbortController(), provider)) {
      if (event.type !== "delta") continue;
      stopped = true;
      break;
    }
    expect(stopped).toBe(true);
    expect(launches).toBe(2);
    expect(await readdir(join(base, "snapshots"))).toEqual([first.workspaceVersion]);
    await expect.poll(() => live.size, { timeout: 5000 }).toBe(0);
    const next = await turn("continue-193", first);
    expect(next.workspaceVersion).not.toBe(first.workspaceVersion);
    const resumed = requests.find((body) => body.includes("continue-193"));
    expect(resumed).toContain("remember-916");
    expect(resumed).not.toContain("unpublished-274");
    expect(await readFile(marker(next.workspaceVersion), "utf8")).toBe(sessionId);
    expect(await readdir(join(base, "attempts"))).toEqual([]);
  } finally {
    children.unsubscribe(observe);
    for (const child of live) child.kill("SIGKILL");
    vi.unstubAllEnvs();
    server.close();
    server.closeAllConnections();
    await rm(root, { recursive: true, force: true });
  }
}, 30000);
