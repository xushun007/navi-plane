import { type Capabilities, defaultHarness, type Target } from "@navi/protocol/public";

export type Option = NonNullable<Target>;
export function targets(config: Capabilities): Option[] {
  const defaults = config.defaults ?? (config.target ? [config.target] : []);
  return [...defaults, ...(config.agents ?? [])];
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
  ["Harness", harness],
  ["模型", (t: Option) => t.model],
  ["沙箱", sandbox],
  ["网络策略", network],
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
    if (label !== "存储" || values.length > 1 || current.cloud?.storage) {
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
