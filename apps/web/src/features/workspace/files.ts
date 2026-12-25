import { workEdit, workList } from "@navi/protocol/public";

export function workspaceFiles(id: string) {
  const root = `/v1/sessions/${id}/workspace`;
  const url = (path: string, version: string) =>
    `${root}/file?${new URLSearchParams({ path, version })}`;
  async function request(path: string, init?: RequestInit) {
    const response = await fetch(path, {
      cache: "no-store",
      signal: AbortSignal.timeout(30000),
      ...init,
    });
    if (response.ok) return response;
    if (response.status === 409) {
      const body = await response.json();
      throw new Error(
        body.code === "SESSION_BUSY"
          ? "任务执行中，结束后可保存。"
          : "工作区已更新，请刷新并核对修改。",
      );
    }
    if (response.status === 413) throw new Error("内容超出沙箱容量限制。");
    if (response.status === 404) throw new Error("工作区或文件已不可用。");
    throw new Error("工作区暂时不可用，请重试。");
  }
  return {
    list: async () => workList.parse(await (await request(root)).json()),
    read: async (path: string, version: string) => {
      const bytes = await (await request(url(path, version))).arrayBuffer();
      return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    },
    download: async (path: string, version: string) => (await request(url(path, version))).blob(),
    save: async (path: string, version: string, content: string) => {
      const input = workEdit.safeParse({ path, version, content });
      if (!input.success) throw new Error("请检查文本长度和特殊字符。");
      const response = await request(`${root}/file`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(input.data),
      });
      return workList.parse(await response.json());
    },
  };
}
export function explain(error: unknown) {
  return error instanceof Error && error.constructor === Error
    ? error.message
    : "连接失败，请刷新重试。";
}
