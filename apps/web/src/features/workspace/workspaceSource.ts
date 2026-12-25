import type { WorkEntry } from "@navi/protocol/public";

export function canPreview(path: string) {
  return /\.(?:md|markdown|html?|[jt]sx)$/i.test(path);
}

export type PreviewInput = {
  path: string;
  content: string;
  entries: WorkEntry[];
  load: (path: string) => Promise<string>;
};

export async function workspaceSource(
  { path, content, entries, load }: PreviewInput,
  signal: AbortSignal,
) {
  const folder = path.slice(0, path.lastIndexOf("/") + 1);
  const name = path.slice(folder.length);
  const siblings = new Set(
    entries
      .filter((entry) => entry.kind === "file" && entry.text && entry.path.startsWith(folder))
      .map((entry) => entry.path.slice(folder.length))
      .filter((name) => !name.includes("/")),
  );
  async function read(file: string) {
    signal.throwIfAborted();
    if (!siblings.has(file)) throw new Error(`项目缺少可用的文本文件：${file}`);
    try {
      return await load(folder + file);
    } catch {
      throw new Error(`无法读取 ${file}，请刷新工作区后重试。`);
    }
  }
  if (/\.html?$/i.test(path)) {
    const { loadPage } = await import("../projects/projectSource");
    return loadPage(content, read);
  }
  const { reactProject } = await import("../projects/reactProject");
  return reactProject({ [name]: content }, { has: (file) => siblings.has(file), load: read });
}
