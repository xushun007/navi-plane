import type { McpFailure, McpProfile } from "@navi/protocol/public";

import { useState } from "react";
import { api } from "../../shared/api/api";
import { Button } from "../../shared/ui/Button";

const reasons: Record<McpFailure, string> = {
  auth: "服务拒绝访问，请核对凭据和授权范围",
  endpoint: "请核对服务路径和 Streamable HTTP 支持",
  transport: "无法访问服务，请检查节点网络和证书",
  timeout: "连接或发现工具超时，请稍后再试",
  handshake: "初始化失败，请核对 MCP 协议兼容性",
  discovery: "工具清单读取失败，请检查分页与响应格式",
  missing: "服务未提供全部已授权工具，请核对工具名",
  schema: "工具定义不兼容，请检查参数结构与任务模式",
};
type Result = Awaited<ReturnType<typeof api.checkMcp>>;
export function McpService({
  service: s,
  targetRef,
  search,
}: {
  service: McpProfile;
  targetRef: string;
  search: boolean;
}) {
  const [state, set] = useState<Result | "idle" | "loading" | "error">("idle");
  async function check() {
    set("loading");
    try {
      set(await api.checkMcp(targetRef, s.version));
    } catch {
      set("error");
    }
  }
  const result = typeof state === "object" ? state : undefined;
  return (
    <article>
      <div className="cap-line">
        <strong>{s.name}</strong>
        <Button variant="outline" disabled={state === "loading"} onClick={check}>
          测试连接
        </Button>
      </div>
      <p>
        {s.tools.length} 个工具 · {search ? "按需加载" : "常规加载"} ·{" "}
        {s.requireApproval?.length ?? 0} 个需确认
      </p>
      <div
        role="status"
        data-status={
          state === "error" || result?.connected === false
            ? "failed"
            : result?.connected
              ? "success"
              : undefined
        }
      >
        {state === "idle"
          ? "未测试"
          : state === "loading"
            ? "测试中…"
            : !result
              ? "无法完成测试，请刷新配置并检查运行节点"
              : result.connected
                ? `连接成功 · ${result.durationMs} ms${result.definitionBytes ? ` · 工具定义 ${result.definitionBytes.toLocaleString()} B` : ""}`
                : `连接失败 · ${result.durationMs} ms · ${result.failure ? reasons[result.failure] : "请检查服务、授权和工具清单"}`}
      </div>
      {s.tools.map((name) => {
        const guarded = s.requireApproval?.includes(name);
        const params = result?.connected
          ? result.inputs?.find((t) => t.name === name)?.parameters
          : undefined;
        return (
          <div className="mcp-tool" key={name}>
            <div className="cap-line">
              <code>{name}</code>
              <span>{guarded ? "逐次确认" : "直接调用"}</span>
            </div>
            {params && (
              <details>
                <summary>{params.length ? `参数（${params.length}）` : "无参数"}</summary>
                {params.map((p) => (
                  <div key={p.name}>
                    <code>{p.name}</code> · {p.required ? "必填" : "可选"}
                  </div>
                ))}
              </details>
            )}
          </div>
        );
      })}
      <details>
        <summary>版本 {s.version.slice(0, 8)}</summary>
        <code>{s.version}</code>
      </details>
    </article>
  );
}
