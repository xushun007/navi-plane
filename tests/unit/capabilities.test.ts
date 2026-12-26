import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { loadRegistry } from "../../apps/agent-server/src/bootstrap/config.ts";

const agent = {
  id: "review",
  name: "Review",
  model: "fixture",
  instructions: "private instructions",
  skills: ["guide"],
  mcp: ["example"],
};
const server = {
  name: "example",
  tools: ["lookup"],
  url: "https://example.org/mcp",
  tokenEnv: "NAVI_MCP_TOKEN_SAMPLE",
};
function registry(
  root: string,
  definition: unknown = agent,
  connection: unknown = server,
  token = "private-token",
) {
  return loadRegistry({
    MODEL_NAME: "fixture",
    MODEL_API_KEY: "fixture",
    MODEL_BASE_URL: "https://model.example.org",
    NAVI_SKILLS_DIR: root,
    NAVI_MCP_SERVERS: JSON.stringify([connection]),
    NAVI_AGENTS: JSON.stringify([definition]),
    NAVI_MCP_TOKEN_SAMPLE: token,
  });
}
const manifest = "---\nname: guide\ndescription: Review a change\n---\nprivate body";
it("pins staged skills and MCP policy per agent across restarts and key rotation", () => {
  const root = mkdtempSync(join(tmpdir(), "navi-skills-"));
  try {
    const file = join(root, "guide", "SKILL.md");
    mkdirSync(join(root, "guide"));
    writeFileSync(file, manifest);
    const initial = registry(root);
    const {
      target,
      agents: [named],
    } = initial.capabilities;
    if (!target || !named) throw new Error();
    expect(initial.resolve(target)?.skills).toBeUndefined();
    expect(initial.resolve(target)?.mcp).toBeUndefined();
    expect(JSON.stringify(named)).not.toMatch(/private|https:|NAVI_MCP/);
    expect(registry(root, agent, server, "rotated").resolve(named)).toBeTruthy();
    expect(registry(root, agent, { ...server, url: `${server.url}/v2` }).resolve(named)).toBeNull();
    expect(registry(root, agent, { ...server, tools: ["other"] }).resolve(named)).toBeNull();
    const forged = structuredClone(named);
    forged.agent.mcp?.[0]?.tools.push("other");
    expect(initial.resolve(forged)).toBeNull();
    writeFileSync(file, `${manifest} v2`);
    expect(registry(root).resolve(named)).toBeNull();
    expect(initial.resolve(named)?.skills?.[0]?.content).not.toContain("v2");
    expect(() => registry(root, agent, { ...server, enabled: false })).toThrow();
    for (const update of [
      { skills: ["../guide"] },
      { skills: ["guide", "guide"] },
      { mcp: ["unknown"] },
      { mcp: ["example", "example"] },
    ])
      expect(() => registry(root, { ...agent, ...update })).toThrow();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
it("rejects unsafe or unsupported manifests and linked paths without echoing content", () => {
  const root = mkdtempSync(join(tmpdir(), "navi-skills-"));
  const dir = join(root, "guide");
  const file = join(dir, "SKILL.md");
  try {
    mkdirSync(dir);
    for (const raw of [
      `${manifest}\n!\x60echo private\x60`,
      `${manifest}\n\x60\x60\x60!\necho private`,
      `${manifest} $ARGUMENTS`,
      manifest.replace("guide", "other"),
      manifest.replace("description", "allowed-tools: Bash\ndescription"),
      manifest.replace("description", "hooks: {}\ndescription"),
      manifest + "x".repeat(65536),
    ]) {
      writeFileSync(file, raw);
      expect(() => registry(root)).toThrow(/^Invalid or unavailable Agent Skill$/);
    }
    rmSync(file);
    writeFileSync(join(root, "SKILL.md"), manifest);
    symlinkSync(join(root, "SKILL.md"), file);
    expect(() => registry(root)).toThrow();
    rmSync(dir, { recursive: true });
    symlinkSync(root, dir);
    expect(() => registry(root)).toThrow();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

it("binds default permissions separately and retains the unprivileged continuation", () => {
  const env = {
    MODEL_NAME: "fixture",
    MODEL_API_KEY: "fixture",
    MODEL_BASE_URL: "https://model.example.org",
    NAVI_MCP_SERVERS: JSON.stringify([server]),
    NAVI_MCP_TOKEN_SAMPLE: "private-token",
    NAVI_AGENTS: JSON.stringify([
      { id: "plain", name: "Plain", instructions: "plain", model: "fixture" },
    ]),
  };
  const before = loadRegistry(env);
  const registry = loadRegistry({
    ...env,
    NAVI_DEFAULT_CAPABILITIES: JSON.stringify({ skills: ["review-guide"], mcp: ["example"] }),
  });
  const {
    target,
    agents: [plain],
    continuations,
  } = registry.capabilities;
  const previous = before.capabilities.target;
  if (!previous || !target) throw new Error();
  expect(continuations).toEqual([previous]);
  expect(target.ref).not.toBe(previous.ref);
  expect(registry.resolve(target)?.mcp?.[0].profile.name).toBe("example");
  expect(registry.resolve(previous)?.mcp).toBeUndefined();
  expect(registry.resolve(previous)?.skills).toBeUndefined();
  expect(registry.resolve({ ...previous, extensions: target.extensions })).toBeNull();
  expect(registry.resolve({ ...target, extensions: undefined })).toBeNull();
  expect(plain).toEqual(before.capabilities.agents[0]);
  expect(registry.resolve(plain)?.skills).toBeUndefined();
  expect(JSON.stringify(registry.capabilities)).not.toMatch(
    /private-token|example.org|优先检查数据丢失/,
  );
  for (const raw of [
    "broken",
    '{"tools":["bash"]}',
    '{"mcp":["missing"]}',
    '{"skills":["../secret"]}',
  ])
    expect(() => loadRegistry({ ...env, NAVI_DEFAULT_CAPABILITIES: raw })).toThrow();
});
