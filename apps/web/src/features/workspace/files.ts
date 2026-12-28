import { workList } from "@navi/protocol/public";

export function workspaceFiles(id: string, volume = false) {
  const root = `/v1/sessions/${id}/workspace${volume ? "/volume" : ""}`;
  const url = (path: string, version: string) =>
    `${root}${volume ? "" : "/file"}?${new URLSearchParams({ path, version })}`;
  async function request(path: string) {
    const response = await fetch(path, {
      cache: "no-store",
      signal: AbortSignal.timeout(30000),
    });
    if (response.ok) return response;
    if (volume && response.status === 409 && path === root)
      throw new Error("持久卷当前离线。请先唤醒云沙箱，或通过云端 Bash 初始化实例，再刷新。");
    if (volume && response.status === 503)
      throw new Error("无法读取持久卷。请检查 AgenticFS 挂载和沙箱连接，再刷新。");
    if (response.status === 409) throw new Error("工作区已更新，请刷新。");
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
  };
}
export function explain(error: unknown) {
  return error instanceof Error && error.constructor === Error
    ? error.message
    : "连接失败，请刷新重试。";
}
