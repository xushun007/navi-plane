import {
  type ArtifactRef,
  approvalReceipt,
  capabilities,
  executionPage,
  identity,
  mcpResult,
  projectRecord,
  type Run,
  registryPage,
  run,
  type SessionInput,
  type SteerInput,
  session,
  skillPreference,
  skillPreview,
  skillRecord,
  steeringItem,
  submissionConflict,
  submissionReceipt,
} from "@navi/protocol/public";

export class StaleVersion extends Error {}
export class StaleContinuation extends Error {}

async function request(path: string, init?: RequestInit): Promise<unknown> {
  const response = await fetch(`/v1/${path}`, init);
  if (response.status === 409) {
    const body = submissionConflict.parse(await response.json());
    if (body.code === "INVALID_INPUTS") throw new Error("请检查附件重名或总大小是否超过 10 MB");
    if (body.code === "WORKSPACE_INACTIVE")
      throw new Error("未发送。发送时工作区由其他对话使用，请在工作区点击“切回此对话”后重新发送。");
    if (body.code === "WORKSPACE_ARCHIVED")
      throw new Error("未发送。工作区已归档，请在工作区面板恢复后再发送。");
    if (body.code === "SANDBOX_UNCONFIRMED")
      throw new Error("未发送。上次沙箱操作结果尚未确认，请打开云沙箱面板核对并处理。");
    if (body.code === "STALE_VERSION") throw new StaleVersion();
    if (body.code === "STALE_CONTINUATION") throw new StaleContinuation();
    throw new Error(
      body.code === "KEY_CONFLICT"
        ? "重试内容与原请求不一致，请核对消息和附件。"
        : "该会话正在执行，请刷新后重试",
    );
  }
  if (!response.ok) throw new Error("请求失败，请检查本地服务");
  return response.json();
}
async function skillRequest(action: string, body: object) {
  const response = await fetch(`/v1/skills/${action}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(24000),
  });
  if (response.status === 409) throw new Error("版本已变化、来源冲突或达到上限，请刷新后核对。");
  if (!response.ok) throw new Error("无法验证技能。请检查来源、文件格式、重名和静态指令限制。");
  return response.json();
}
export const api = {
  searchRegistry: async (search: string, cursor?: string) =>
    registryPage.parse(
      await request("capabilities/registry", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ search, cursor }),
        signal: AbortSignal.timeout(18000),
      }),
    ),
  approve: async (runId: string, id: string, allow: boolean) => {
    const path = `/v1/runs/${runId}/approval`;
    const res = await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, allow }),
      signal: AbortSignal.timeout(10000),
    }).catch(() => undefined);
    if (res?.status === 204) return allow;
    // Another tab may have won, or the POST response may have been lost. Never replay it.
    const lookup = await fetch(`${path}/${id}`, {
      signal: AbortSignal.timeout(5000),
      cache: "no-store",
    });
    if (lookup.status === 404 && res?.status === 409) return null;
    if (!lookup.ok) throw new Error();
    const receipt = approvalReceipt.parse(await lookup.json());
    if (receipt.runId !== runId || receipt.id !== id) throw new Error();
    return receipt.allow;
  },
  skillRevision: async (id: string) => skillPreview.parse(await request(`skills/${id}`)),
  skills: async () => skillRecord.array().parse(await request("skills")),
  inspectSkill: async (source: object) => skillPreview.parse(await skillRequest("preview", source)),
  installSkill: async (input: object) => skillRecord.parse(await skillRequest("install", input)),
  activateSkill: async (id: string, previous: string) =>
    skillRecord.parse(await skillRequest("activate", { id, previous })),
  checkMcp: async (ref: string, version: string) =>
    mcpResult.parse(
      await request("capabilities/check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ref, version }),
        signal: AbortSignal.timeout(24000),
      }),
    ),
  setSkill: async (version: string, enabled: boolean) =>
    skillPreference.parse(
      await request("capabilities/skill", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ version, enabled }),
      }),
    ),
  executions: async (query: string, signal: AbortSignal) =>
    executionPage.parse(await request(`executions?${query}`, { signal, cache: "no-store" })),
  execution: async (id: string, signal: AbortSignal) =>
    run.parse(await request(`runs/${id}`, { signal, cache: "no-store" })),
  projects: async () =>
    projectRecord
      .array()
      .parse(await request("projects", { cache: "no-store", signal: AbortSignal.timeout(10000) })),
  saveProject: async (body: string, key: string, id?: string) =>
    projectRecord.parse(
      await request(id ? `projects/${id}` : "projects", {
        method: id ? "PUT" : "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": key },
        body,
        signal: AbortSignal.timeout(10000),
      }),
    ),
  me: async () => identity.parse(await request("me")),
  list: async () => session.array().parse(await request("sessions")),
  capabilities: async () => capabilities.parse(await request("capabilities")),
  history: async (id: string) => run.array().parse(await request(`sessions/${id}/runs`)),
  receipt: async (id: string, key: string) =>
    submissionReceipt.nullable().parse(
      await request(id ? `submission?sessionId=${id}` : "submission", {
        headers: { "Idempotency-Key": key },
        signal: AbortSignal.timeout(5000),
        cache: "no-store",
      }),
    ),
  send: async (
    id: string,
    ref: string | null,
    text: string,
    files: SessionInput[],
    key: string,
    continueFrom?: string,
    artifact?: ArtifactRef,
    projectId?: string,
  ) => {
    if (!id && !ref) throw new Error("请先选择可用的 Agent");
    const path = id ? `sessions/${id}/runs` : "runs";
    const body = JSON.stringify(
      id ? { text, files, continueFrom, artifact } : { ref, text, files, projectId },
    );
    const post = () =>
      request(path, {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": key },
        body,
        signal: AbortSignal.timeout(30000),
      });
    try {
      return run.parse(await post());
    } catch (error) {
      if (
        !(error instanceof TypeError) &&
        !(error instanceof DOMException && error.name === "TimeoutError")
      )
        throw error;
      return run.parse(await post());
    }
  },
  feedback: async (id: string, value: Run["feedback"]) =>
    run.parse(
      await request(`runs/${id}/feedback`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ value }),
      }),
    ),
  steer: async (runId: string, input: SteerInput) => {
    const response = await fetch(`/v1/runs/${runId}/steer`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
      signal: AbortSignal.timeout(15000),
    });
    if (response.status === 409 || response.status === 404) return null;
    if (!response.ok) throw new Error("未收到追加指令确认");
    const item = steeringItem.parse(await response.json());
    if (item.id !== input.id || item.text !== input.text) throw new Error("指令回执不匹配");
    return item;
  },
  cancel: (id: string, signal?: AbortSignal) =>
    request(`runs/${id}/cancel`, { method: "POST", signal }),
};
