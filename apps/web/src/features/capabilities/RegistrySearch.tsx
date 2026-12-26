import type { RegistryPage } from "@navi/protocol/public";
import { useState } from "react";
import { api } from "../../shared/api/api";
import { Button } from "../../shared/ui/Button";
import { CopyText } from "../../shared/ui/CopyText";

export function RegistrySearch() {
  const [text, setText] = useState("");
  const [query, setQuery] = useState("");
  const [pages, setPages] = useState<RegistryPage[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [compatible, setCompatible] = useState(false);
  const next = pages.at(-1)?.next;
  async function search(cursor?: string) {
    const term = cursor ? query : text.trim();
    if (!cursor) {
      setPages([]);
      setQuery(term);
    }
    setBusy(true);
    setError("");
    try {
      const result = await api.searchRegistry(term, cursor);
      setPages((old) => [...old, result]);
    } catch {
      setError("无法获取目录，请核对关键词或稍后重试。已绑定的服务不受影响。");
    } finally {
      setBusy(false);
    }
  }
  const distinct = new Map(pages.flatMap((p) => p.servers).map((s) => [s.name, s]));
  const servers = Array.from(distinct.values()).filter((s) => !compatible || s.endpoints.length);
  return (
    <details className="registry-search">
      <summary>发现服务 · 官方 MCP Registry</summary>
      <p>
        搜索词将发送到公开目录。条目由发布者提供，搜索不会连接或授权这些服务。请先核验发布者、域名和认证方式。
      </p>
      <form
        className="cap-line"
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy) void search();
        }}
      >
        <input
          aria-label="搜索 MCP 服务"
          placeholder="服务名，至少 3 个字符"
          minLength={3}
          maxLength={100}
          required
          disabled={busy}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <Button type="submit" disabled={busy || text.trim().length < 3}>
          搜索
        </Button>
      </form>
      <label>
        <input
          type="checkbox"
          checked={compatible}
          onChange={(e) => setCompatible(e.target.checked)}
        />{" "}
        仅显示提供可导出 HTTP 地址的条目
      </label>
      {error && <p role="alert">{error}</p>}
      {busy && <p role="status">正在查询官方目录…</p>}
      {!!pages.length && (
        <p>
          “{query}” · 已显示 {servers.length} 个服务
        </p>
      )}
      {servers.map((server) => (
        <article key={server.name}>
          <strong>
            <bdi>{server.name}</bdi>
          </strong>{" "}
          · <bdi>{server.version}</bdi>
          <p>{server.description}</p>
          {server.endpoints.length ? (
            server.endpoints.map((url) => {
              const alias =
                "mcp-" +
                server.name
                  .split("/")
                  .at(-1)
                  ?.toLowerCase()
                  .replace(/[^a-z0-9-]/g, "-")
                  .slice(0, 28);
              const config = JSON.stringify(
                { mcpServers: { [alias]: { type: "http", url } } },
                null,
                2,
              );
              return (
                <details key={url}>
                  <summary>{url}</summary>
                  <pre>{config}</pre>
                  <CopyText text={config} label="复制连接配置" />
                  <p>
                    由管理员合并到 NAVI_MCP_SERVERS，并在 NAVI_MCP_POLICY 为 {alias}{" "}
                    单独指定允许的工具，再绑定到助手。版本号来自目录，远端服务可能更新。
                  </p>
                </details>
              );
            })
          ) : (
            <small>无可直接导出的 HTTPS 地址，可能依赖本地进程、自定义请求头或其他传输方式。</small>
          )}
        </article>
      ))}
      {next && (
        <Button variant="outline" disabled={busy} onClick={() => search(next)}>
          加载更多
        </Button>
      )}
    </details>
  );
}
