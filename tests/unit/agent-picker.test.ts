import { expect, it } from "vitest";
import {
  boundTools,
  capabilitySummary,
  effectiveTarget,
  fields,
  type Option,
  preferred,
  targets,
} from "../../apps/web/src/features/chat/targets.ts";
import { runActivity } from "../../apps/web/src/features/runs/runActivity.ts";
import { matchesTarget, run } from "../../packages/protocol/src/public.ts";

const base = { ref: "a".repeat(64), model: "first" };
const cloud = { ...base, ref: "b".repeat(64), sandbox: true, cloud: { allowInternet: false } };
const limited = {
  ...cloud,
  ref: "c".repeat(64),
  cloud: { allowInternet: false, allowedDomains: ["example.com"] },
};

it("chooses a registered configuration and applies dependent settings in order", () => {
  const second = { ...limited, ref: "d".repeat(64), model: "second" };
  const another = { ...base, ref: "e".repeat(64), harness: "test-engine" };
  const all = targets({ target: limited, defaults: [limited, cloud, base, second, another] });
  expect(preferred(all)).toEqual(base);
  expect(preferred([])).toBeUndefined();
  const choose = (current: Option, label: string, value: string) =>
    fields(all, current)
      .find((f) => f.label === label)
      ?.select(value);
  expect(choose(base, "运行环境", "云端 Linux")).toEqual(cloud);
  expect(choose(base, "联网权限", "限定联网")).toBeUndefined();
  expect(choose(cloud, "联网权限", "限定联网")).toEqual(limited);
  expect(choose(limited, "模型", "second")).toEqual(second);
  expect(choose(second, "执行引擎", "test-engine")).toEqual(another);
  expect(matchesTarget(base, { ...base, harness: "Claude Agent SDK" })).toBe(true);
  expect(matchesTarget(base, { ...base, harness: "test-engine" })).toBe(false);
});

it("shows only eligible built-ins for legacy targets, prior runs and project drafts", () => {
  expect(boundTools(base, false, false)).toEqual(["save_file"]);
  expect(boundTools(base, true, true)).toEqual([
    "list_files",
    "read_file",
    "edit_file",
    "review_run",
  ]);
  expect(boundTools(cloud, true, false)).toEqual(["save_file", "bash", "review_run"]);
  const agent: NonNullable<Option["agent"]> = {
    id: "writer",
    name: "Writer",
    description: "",
    tools: ["save_file"],
  };
  expect(boundTools({ ...base, agent }, true, false)).toEqual(["save_file"]);
  expect(boundTools({ ...base, agent: { ...agent, tools: ["bash"] } }, true, true)).toEqual([
    "bash",
    "review_run",
  ]);
  expect(capabilitySummary({ ...base, agent }, true)).toContain("可提议项目修改");
  expect(capabilitySummary({ ...base, agent: { ...agent, tools: [] } }, false)).toContain(
    "仅文本回复",
  );
});

it("distinguishes skill loading, MCP calls, preparing arguments and lost connections", () => {
  const current = run.parse({
    id: crypto.randomUUID(),
    sessionId: crypto.randomUUID(),
    started: 1,
    finished: null,
    status: "RUNNING",
    sequence: 1,
    text: "test",
    answer: "",
    steps: [{ id: crypto.randomUUID(), tool: "skill", status: "running" }],
  });
  expect(runActivity(current, false)).toBe("加载技能");
  current.steps[0].name = "release-notes";
  expect(runActivity(current, false)).toBe("加载技能 release-notes");
  current.steps[0] = { ...current.steps[0], tool: "mcp", name: "catalog.lookup" };
  expect(runActivity(current, false)).toBe("调用 MCP 工具 catalog.lookup");
  current.steps[0].phase = "preparing";
  expect(runActivity(current, false)).toBe("正在准备工具参数");
  current.context = {
    source: "new",
    priorTurns: 0,
    missingTurns: 0,
    recoveredTurns: 0,
    omittedTurns: 0,
    truncatedAnswers: 0,
    transcriptMissing: false,
    modelPhase: "active",
  };
  expect(runActivity(current, false)).toBe("正在准备工具参数");
  current.steps = [];
  expect(runActivity(current, false)).toBe("模型处理中");
  current.context.modelPhase = "compacting";
  expect(runActivity(current, false)).toBe("正在压缩上下文");
  current.context.modelPhase = "finalizing";
  expect(runActivity(current, false)).toBe("正在完成本轮");
  expect(runActivity(current, true)).toBe("等待重新连接");
});

it("keeps personal resources out of disabled, shadowed and named-agent bindings", () => {
  const profile = { name: "sample", description: "sample", version: "a".repeat(64) };
  const skill = {
    repo: "local" as const,
    path: "SKILL.md" as const,
    commit: profile.version,
    profile,
    id: crypto.randomUUID(),
    active: true,
    hasAssets: true,
  };
  expect(effectiveTarget(base, [], [skill]).personalSkills).toEqual([skill]);
  expect(effectiveTarget(base, [profile.version], [skill]).personalSkills).toEqual([]);
  const bound = { ...base, extensions: { skills: [{ ...profile, version: "b".repeat(64) }] } };
  expect(effectiveTarget(bound, [], [skill]).personalSkills).toEqual([]);
  const named = { ...base, agent: { id: "sample", name: "Sample", description: "", tools: [] } };
  expect(effectiveTarget(named, [], [skill]).personalSkills).toBeUndefined();
});
