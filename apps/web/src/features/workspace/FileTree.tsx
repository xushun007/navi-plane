import { hotkeysCoreFeature, syncDataLoaderFeature } from "@headless-tree/core";
import { useTree } from "@headless-tree/react";
import type { WorkEntry } from "@navi/protocol/public";
import { ChevronDown, ChevronRight, File, FileText } from "lucide-react";
import { useMemo } from "react";

type Props = { entries: WorkEntry[]; selected?: string; onSelect: (path: string) => void };
export function FileTree({ entries, selected, onSelect }: Props) {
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
