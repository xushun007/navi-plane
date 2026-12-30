import {
  builtinPolicy,
  type Capabilities,
  defaultHarness,
  externalHarness,
  harnessCapabilities,
  type Target,
} from "@navi/protocol/public";

export type Option = NonNullable<Target> & {
  personalSkills?: Capabilities["personalSkills"];
};
export function targets(config: Capabilities): Option[] {
  const defaults = config.defaults ?? (config.target ? [config.target] : []);
  return [
    ...defaults,
    ...(config.agents ?? []).filter((agent) => agent.harness !== externalHarness),
  ];
}
export const role = (t: Option) => t.agent?.id ?? "";
export const agentName = (t: Option) => t.agent?.name ?? "通用助手";
export const harness = (t: Option) => t.harness ?? defaultHarness;
export const sandbox = (t: Option) =>
  t.cloud ? "云端 Linux" : t.sandbox || t.agent?.tools.includes("bash") ? "虚拟 Bash" : "无沙箱";
export const network = (t: Option) =>
  !t.cloud
    ? "不适用"
    : t.cloud.allowedDomains
      ? "限定联网"
      : t.cloud.allowInternet
        ? "允许公网"
        : "禁止公网";
export function summary(t: Option) {
  return [t.model, sandbox(t), t.cloud && network(t), t.cloud?.storage && "AgenticFS"]
    .filter(Boolean)
    .join(" · ");
}
const dimensions = [
  ["执行引擎", harness],
  ["模型", (t: Option) => t.model],
  ["运行环境", sandbox],
  ["联网权限", network],
  ["存储", (t: Option) => (t.cloud?.storage ? "AgenticFS" : "工作区快照")],
] as const;

export function preferred(options: Option[], previous?: Option) {
  let pool = options;
  if (previous) {
    for (const [, key] of dimensions) {
      const same = pool.filter((t) => key(t) === key(previous));
      if (!same.length) break;
      pool = same;
    }
  }
  return (
    pool.find((t) => sandbox(t) === "无沙箱") ??
    pool.find((t) => !t.cloud) ??
    pool.find((t) => network(t) === "禁止公网") ??
    pool[0]
  );
}

export function fields(options: Option[], current: Option) {
  let pool = options.filter((t) => role(t) === role(current));
  const fields = [];
  for (const [label, key] of dimensions) {
    const group = pool;
    const values = [...new Set(group.map(key))];
    if (values.length > 1) {
      fields.push({
        label,
        values,
        value: key(current),
        select: (value: string) =>
          preferred(
            group.filter((t) => key(t) === value),
            current,
          ),
      });
    }
    pool = group.filter((t) => key(t) === key(current));
  }
  if (pool.length > 1) {
    const versions = pool;
    fields.push({
      label: "配置版本",
      value: current.ref,
      values: versions.map((t) => t.ref),
      select: (ref: string) => versions.find((t) => t.ref === ref),
    });
  }
  return fields;
}

// Match the run-specific built-ins in the Claude adapter. Older targets omit agent metadata.
export function boundTools(target: Option, history: boolean, project: boolean) {
  const policy = builtinPolicy(target, history, project);
  const tools: string[] = [];
  if (policy.project) tools.push("list_files", "read_file", "edit_file");
  if (policy.file) tools.push("save_file");
  if (policy.bash) tools.push("bash");
  if (policy.review) tools.push("review_run");
  return tools;
}

export function interactionSummary(target: Option) {
  const features = harnessCapabilities(target);
  return [
    features.steering && "追加指令",
    features.resume === "native" && "原生续接",
    features.resume === "history" && "历史补入",
    features.reasoning === "text" && "思考文本",
    features.reasoning === "status" && "思考状态",
    features.usage && "用量统计",
    features.rewindConversation && "对话回退",
  ]
    .filter(Boolean)
    .join(" · ");
}

export function capabilitySummary(target: Option, project: boolean) {
  const { agent } = target;
  const extensions = agent ?? target.extensions;
  if (!extensions) return "";
  const skills = extensions.skills?.length ?? 0;
  const servers = extensions.mcp?.length ?? 0;
  const labels = [];
  if (agent?.tools.includes("save_file")) labels.push(project ? "可提议项目修改" : "可生成文件");
  if (skills) labels.push(`${skills} 个技能`);
  if (servers) labels.push(`${servers} 个 MCP 服务`);
  if (!labels.length && agent && !agent.tools.length && !target.sandbox) labels.push("仅文本回复");
  return labels.map((label) => ` · ${label}`).join("");
}

// Presentation only. Session matching always uses the full signed-off profile.
export function effectiveTarget(
  target: Option,
  disabled?: string[],
  personal?: Capabilities["personalSkills"],
): Option {
  if (!target.agent && personal?.length) {
    const bound = target.extensions?.skills ?? [];
    const extra = personal.filter(
      ({ profile }) =>
        !bound.some((b) => b.name === profile.name) && !disabled?.includes(profile.version),
    );
    target = {
      ...target,
      personalSkills: extra,
      extensions: { ...target.extensions, skills: [...bound, ...extra.map((r) => r.profile)] },
    };
  }
  const profile = target.agent ?? target.extensions;
  if (!disabled?.length || !profile?.skills) return target;
  const skills = profile.skills.filter((s) => !disabled.includes(s.version));
  return target.agent
    ? { ...target, agent: { ...target.agent, skills } }
    : { ...target, extensions: { ...profile, skills } };
}
