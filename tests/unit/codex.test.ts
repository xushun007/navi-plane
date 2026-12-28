import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { loadRegistry } from "../../apps/agent-server/src/bootstrap/config.ts";
import { codexTools } from "../../apps/agent-server/src/harness/codex/tools.ts";
import { openRuntime } from "../../apps/agent-server/src/tools/runtime.ts";

const settings = {
  MODEL_BASE_URL: "https://claude.example/anthropic",
  MODEL_NAME: "primary",
  MODEL_API_KEY: "primary-key",
  NAVI_CODEX_MODEL: "test",
  NAVI_CODEX_BASE_URL: "https://gateway.example/v1",
  NAVI_CODEX_API_KEY: "private-key",
};
it("isolates credentials and pins Codex routing independently of Claude", () => {
  const config = loadRegistry(settings);
  const {
    target,
    agents: [codex],
  } = config.capabilities;
  if (!target) throw Error("expected Claude target");
  expect(config.resolve(target)?.key).toBe("primary-key");
  expect(config.resolve(codex)?.key).toBe("private-key");
  expect(config.resolve({ ...codex, harness: target.harness })).toBeNull();
  expect(config.resolve({ ...codex, sandbox: true })).toBeNull();
  expect(JSON.stringify(config.capabilities)).not.toMatch(/private-key|primary-key|\.example/);
  expect(loadRegistry({ ...settings, NAVI_CODEX_API_KEY: "rotated" }).resolve(codex)?.key).toBe(
    "rotated",
  );
  expect(loadRegistry({ ...settings, NAVI_CODEX_MODEL: "other" }).resolve(codex)).toBeNull();
  expect(
    loadRegistry({ ...settings, NAVI_CODEX_BASE_URL: "https://other.example/v1" }).resolve(codex),
  ).toBeNull();
  expect(() =>
    loadRegistry({ ...settings, NAVI_CODEX_BASE_URL: settings.MODEL_BASE_URL }),
  ).toThrow();
  expect(() => loadRegistry({ ...settings, NAVI_CODEX_API_KEY: "" })).toThrow();
});
it("exposes only draft tools for project edits and rejects unexpected and repeated calls", async () => {
  const projectSource = [{ name: "demo.ts", content: "const x = 1;" }];
  const signal = new AbortController().signal;
  const registry = loadRegistry(settings);
  const target = registry.capabilities.agents[0];
  const provider = registry.resolve(target);
  if (!provider) throw Error("Missing provider");
  const runtime = await openRuntime(
    {
      projectSource,
      sessionId: randomUUID(),
      text: "edit",
      target,
      workspaceVersion: null,
      harnessState: null,
    },
    provider,
    { cwd: "", checkpoint: async () => randomUUID() },
    [],
    signal,
  );
  await using _scope = { [Symbol.asyncDispose]: runtime.close };
  const tools = codexTools(runtime, signal);
  expect(tools.specs.map((s) => s.name)).toEqual(["list_files", "read_file", "edit_file"]);
  const call = {
    callId: "a",
    tool: "edit_file",
    arguments: { name: "demo.ts", old_string: "1", new_string: "2" },
  };
  const events = [];
  for await (const e of tools.invoke(call, () => {})) events.push(e);
  expect(events.at(-1)).toMatchObject({ type: "step", step: { tool: "edit", status: "success" } });
  expect(tools.files()[0].content).toBe("const x = 2;");
  expect(projectSource[0].content).toBe("const x = 1;");
  await expect(tools.invoke(call, () => {}).next()).rejects.toThrow();
  await expect(
    tools.invoke({ ...call, callId: "b", tool: "bash" }, () => {}).next(),
  ).rejects.toThrow();
});
