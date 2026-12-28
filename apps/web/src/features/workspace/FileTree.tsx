import { hotkeysCoreFeature, syncDataLoaderFeature } from "@headless-tree/core";
import { useTree } from "@headless-tree/react";
import type { WorkEntry } from "@navi/protocol/public";
import { ChevronDown, ChevronRight, File, FileText } from "lucide-react";
import { useMemo, useState } from "react";

type Props = { entries: WorkEntry[]; selected?: string; onSelect: (path: string) => void };
export function FileTree(props: Props) {
  return props.entries.length > 2048 ? <PagedFiles {...props} /> : <SmallTree {...props} />;
}

function PagedFiles({ entries, selected, onSelect }: Props) {
  const [query, search] = useState("");
  const [page, move] = useState(0);
  const size = 100;
  const matches = useMemo(() => {
    const text = query.toLowerCase();
    return text ? entries.filter((entry) => entry.path.toLowerCase().includes(text)) : entries;
  }, [entries, query]);
  const pages = Math.max(1, Math.ceil(matches.length / size));
  function filter(value: string) {
    search(value);
    move(0);
  }
  return (
    <>
      <div className="work-pages">
        <input
          type="search"
          aria-label="搜索工作区路径"
          placeholder="搜索路径"
          value={query}
          onChange={(e) => filter(e.target.value)}
        />
        <div>
          <button type="button" aria-label="上一页" disabled={!page} onClick={() => move(page - 1)}>
            ‹
          </button>
          <span>
            {page + 1} / {pages}
          </span>
          <button
            type="button"
            aria-label="下一页"
            disabled={page + 1 >= pages}
            onClick={() => move(page + 1)}
          >
            ›
          </button>
        </div>
      </div>
      <div className="work-tree" key={JSON.stringify([query, page])}>
        {!matches.length && <span>没有匹配的路径</span>}
        {matches.slice(page * size, (page + 1) * size).map(({ path, kind }) => (
          <button
            key={path}
            type="button"
            title={path}
            aria-current={selected === path}
            onClick={() => (kind === "directory" ? filter(`${path}/`) : onSelect(path))}
          >
            {kind === "directory" ? <ChevronRight size={15} /> : <File size={15} />}
            <bdi>
              {path}
              {kind === "directory" ? "/" : ""}
            </bdi>
          </button>
        ))}
      </div>
    </>
  );
}
function SmallTree({ entries, selected, onSelect }: Props) {
  const { children, files } = useMemo(() => {
    const children = new Map<string, string[]>();
    const files = new Map<string, WorkEntry>();
    for (const entry of [...entries].sort(
      (a, b) =>
        a.kind.localeCompare(b.kind) || a.path.localeCompare(b.path, undefined, { numeric: true }),
    )) {
      const path = entry.path;
      files.set(path, entry);
      const parent = path.substring(0, path.lastIndexOf("/")) || "/";
      const siblings = children.get(parent) ?? [];
      siblings.push(path);
      children.set(parent, siblings);
    }
    return { children, files };
  }, [entries]);
  const tree = useTree<WorkEntry | undefined>({
    rootItemId: "/",
    initialState: { expandedItems: [...children.keys()] },
    getItemName: (item) => item.getId().split("/").pop() ?? "",
    isItemFolder: (item) => item.getId() === "/" || item.getItemData()?.kind === "directory",
    dataLoader: { getItem: (id) => files.get(id), getChildren: (id) => children.get(id) ?? [] },
    onPrimaryAction: (item) => {
      if (!item.isFolder()) onSelect(item.getId());
    },
    features: [syncDataLoaderFeature, hotkeysCoreFeature],
  });
  return (
    <div {...tree.getContainerProps()} role="tree" aria-label="工作区文件" className="work-tree">
      {tree.getItems().map((item) => {
        const path = item.getId();
        const Icon = item.isFolder()
          ? item.isExpanded()
            ? ChevronDown
            : ChevronRight
          : item.getItemData()?.text
            ? FileText
            : File;
        return (
          <button
            type="button"
            key={path}
            {...item.getProps()}
            aria-current={selected === path}
            title={path}
            style={{ paddingLeft: 8 + item.getItemMeta().level * 13 }}
          >
            <Icon size={15} />
            <bdi>{item.getItemName()}</bdi>
          </button>
        );
      })}
    </div>
  );
}
