import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { claude } from "../../apps/agent-server/src/harness/claude/claude.ts";
import { messagesFixture } from "../fixtures/messages.ts";

it("reads the selected project and proposes a targeted SDK edit without leaking file content into steps", async () => {
  const root = await mkdtemp(join(tmpdir(), "navi-project-"));
  vi.stubEnv("NAVI_DATA_DIR", root);
  const { server, requests } = messagesFixture();
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing port");
    const provider = {
      model: "deepseek-v4.1-flash",
      effort: "low" as const,
      key: "fixture-only",
      baseURL: `http://127.0.0.1:${address.port}`,
    };
    const marker = randomUUID();
    const content = `export default ()=><h1 className="light">${marker}</h1>`;
    const events = [];
    for await (const event of claude(
      {
        sessionId: randomUUID(),
        workspaceVersion: null,
        harnessState: null,
        text: "project-edit-regression",
        target: { model: provider.model, ref: "e".repeat(64) },
        files: [],
        projectSource: [
          { name: "App.tsx", content },
          { name: "styles.css", content: "h1{}" },
        ],
      },
      new AbortController(),
      provider,
    )) {
      events.push(event);
    }
    for (const raw of requests)
      expect(JSON.parse(raw)).toMatchObject({ output_config: { effort: "low" } });
    expect(requests.some((r) => r.includes("mcp__project__edit_file"))).toBe(true);
    expect(requests.some((r) => r.includes("mcp__navi__save_file"))).toBe(false);
    expect(requests.some((r) => r.includes(marker) && r.includes("toolu_project_read"))).toBe(true);
    expect(events.at(-1)).toMatchObject({
      type: "done",
      artifacts: [{ name: "App.tsx", content: content.replace("light", "dark") }],
    });
    const steps = events.filter((e) => e.type === "step");
    expect(steps.filter((e) => e.step.status === "success").map((e) => e.step.tool)).toEqual([
      "read",
      "read",
      "edit",
    ]);
    const edits = steps.filter((e) => e.step.tool === "edit").map((e) => e.step);
    expect(edits).toMatchObject([
      { status: "running", phase: "preparing" },
      { status: "running", phase: "executing", name: "App.tsx" },
      { status: "success", name: "App.tsx" },
    ]);
    expect(edits[0].name).toBeUndefined();
    expect(new Set(edits.map((e) => e.id)).size).toBe(1);
    expect(JSON.stringify(steps)).not.toContain(marker);
  } finally {
    server.closeAllConnections();
    server.close();
    vi.unstubAllEnvs();
    await rm(root, { recursive: true, force: true });
  }
}, 30000);
