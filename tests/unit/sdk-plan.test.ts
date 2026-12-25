import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { claude } from "../../apps/agent-server/src/harness/claude/claude.ts";
import { taskPlan } from "../../apps/agent-server/src/harness/claude/plan.ts";
import { messagesFixture } from "../fixtures/messages.ts";

it("publishes only confirmed, validated task lists from this run", () => {
  const updates = taskPlan();
  const output = {
    oldTodos: [{ content: "old private data" }],
    newTodos: [
      { content: "检查\n数据", status: "completed", activeForm: "private" },
      { content: "API_KEY=fixture-only", status: "pending" },
    ],
  };
  updates.start("denied");
  updates.start("accepted");
  expect(updates.finish("unrelated", false, output)).toBeUndefined();
  expect(updates.finish("denied", true, output)).toBeUndefined();
  expect(updates.finish("denied", false, output)).toBeUndefined();
  expect(updates.finish("accepted", undefined, output)).toEqual([
    { title: "检查 数据", status: "completed" },
    { title: "[已隐藏可能包含凭据的内容]", status: "pending" },
  ]);
  expect(updates.finish("accepted", false, output)).toBeUndefined();
  for (const invalid of [
    null,
    { newTodos: [{ content: "?", status: "failed" }] },
    { newTodos: Array(51).fill(output.newTodos[0]) },
  ]) {
    updates.start("invalid");
    expect(updates.finish("invalid", false, invalid)).toBeUndefined();
  }
  updates.start("clear");
  expect(updates.finish("clear", false, { newTodos: [] })).toEqual([]);
});

it("offers only the native TodoWrite planner and translates successful SDK updates", async () => {
  const dir = await mkdtemp(join(tmpdir(), "navi-sdk-plan-"));
  vi.stubEnv("NAVI_DATA_DIR", dir);
  const { server, requests } = messagesFixture();
  try {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("No local server");
    const model = "deepseek-flash";
    const events = [];
    for await (const event of claude(
      {
        sessionId: crypto.randomUUID(),
        text: "plan-regression",
        workspaceVersion: null,
        harnessState: null,
        target: { model, ref: "a".repeat(64) },
      },
      new AbortController(),
      { model, key: "fixture-only", baseURL: `http://127.0.0.1:${address.port}` },
    ))
      events.push(event);
    const request = JSON.parse(requests[0]);
    expect(request.tools).toContainEqual(expect.objectContaining({ name: "TodoWrite" }));
    expect(request.tools).not.toContainEqual(expect.objectContaining({ name: "Bash" }));
    expect(JSON.stringify(request.system)).toContain("Skip it for simple requests");
    expect(events.filter((e) => e.type === "plan").map((e) => e.plan)).toEqual([
      [
        { title: "检查数据", status: "in_progress" },
        { title: "验证结果", status: "pending" },
      ],
      [
        { title: "检查数据", status: "completed" },
        { title: "验证结果", status: "completed" },
      ],
    ]);
    expect(events.some((e) => e.type === "step")).toBe(false);
    expect(JSON.stringify(events)).not.toContain("private-form");
    expect(events.at(-1)?.type).toBe("done");
  } finally {
    server.closeAllConnections();
    server.close();
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true, force: true });
  }
}, 45000);
