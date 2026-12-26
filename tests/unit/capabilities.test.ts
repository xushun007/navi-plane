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
