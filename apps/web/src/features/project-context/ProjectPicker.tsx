import { type ProjectRecord, projectInput } from "@navi/protocol/public";
import { Check, Folder, Pencil, Plus, X } from "lucide-react";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { api } from "../../shared/api/api";
import { Button } from "../../shared/ui/Button";
import "./project.css";

function useCatalog() {
  const [items, setItems] = useState<ProjectRecord[]>([]);
  const [status, setStatus] = useState<"loading" | "failed" | "ready">("loading");
  useEffect(() => {
    if (status !== "loading") return;
    let active = true;
    api
      .projects()
      .then((list) => {
        if (!active) return;
        setItems(list);
        setStatus("ready");
      })
      .catch(() => {
        if (active) setStatus("failed");
      });
    return () => {
      active = false;
    };
  }, [status]);
  const byId = useMemo(() => new Map(items.map((item) => [item.id, item])), [items]);
  return {
    items,
    find: (id?: string) => (id ? byId.get(id) : undefined),
    status,
    reload: () => setStatus("loading"),
    update: (item: ProjectRecord) =>
      setItems((list) => [item, ...list.filter((i) => i.id !== item.id)]),
  };
}

const Catalog = createContext<ReturnType<typeof useCatalog> | null>(null);

export function ProjectProvider({ children }: { children: ReactNode }) {
  const catalog = useCatalog();
  return <Catalog.Provider value={catalog}>{children}</Catalog.Provider>;
}

export function useProjects() {
  const catalog = useContext(Catalog);
  if (!catalog) throw new Error("Missing ProjectProvider");
  return catalog;
}

const links = [
  ["repository", "代码仓库"],
  ["document", "参考文档"],
] as const;

function ProjectForm({
  project,
  saved,
  cancel,
}: {
  project?: ProjectRecord;
  saved: (item: ProjectRecord) => void;
  cancel: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, fail] = useState("");
  const attempt = useRef<{ key: string; body: string }>(undefined);
  return (
    <form
      className="business-form"
      onSubmit={async (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (busy) return;
        const data = new FormData(event.currentTarget);
        const input = projectInput.safeParse({
          name: data.get("name"),
          description: data.get("description"),
          resources: links.flatMap(([kind]) =>
            String(data.get(kind))
              .split(/\s+/)
              .filter(Boolean)
              .map((url) => ({ kind, url })),
          ),
        });
        if (!input.success) {
          fail("请检查项目名称和链接。最多 8 个 HTTPS 链接，请移除账号、参数和锚点。");
          return;
        }
        setBusy(true);
        fail("");
        const body = JSON.stringify(input.data);
        if (attempt.current?.body !== body) attempt.current = { body, key: crypto.randomUUID() };
        try {
          saved(await api.saveProject(body, attempt.current.key, project?.id));
        } catch {
          fail("保存失败，请检查项目内容和服务连接后重试。");
        } finally {
          setBusy(false);
        }
      }}
    >
      <h2>{project ? "编辑项目" : "新建项目"}</h2>
      <label>
        项目名称
        <input
          name="name"
          required
          pattern={".*\\S.*"}
          maxLength={80}
          disabled={busy}
          defaultValue={project?.name}
        />
      </label>
      <label>
        项目说明
        <textarea
          name="description"
          rows={3}
          maxLength={2000}
          disabled={busy}
          defaultValue={project?.description}
          placeholder="背景、目标或约定（可选）"
        />
      </label>
      {links.map(([kind, label]) => (
        <label key={kind}>
          {label}
          <textarea
            name={kind}
            rows={2}
            disabled={busy}
            placeholder="每行一个 HTTPS 链接（可选）"
            defaultValue={project?.resources
              .filter((r) => r.kind === kind)
              .map((r) => r.url)
              .join("\n")}
          />
        </label>
      ))}
      <small>修改从关联会话和任务的下一次提交生效。链接不会授予访问权限，请勿填写密钥。</small>
      {error && <small role="alert">{error}</small>}
      <div className="picker-actions">
        <Button disabled={busy} variant="ghost" onClick={cancel}>
          取消
        </Button>
        <Button type="submit" disabled={busy}>
          {project ? "保存项目" : "创建并选择"}
        </Button>
      </div>
    </form>
  );
}

export function ProjectPicker({
  id,
  onChange,
  disabled,
}: {
  id?: string;
  onChange?: (id?: string) => void;
  disabled?: boolean;
}) {
  const catalog = useProjects();
  const current = catalog.find(id);
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [editing, edit] = useState<ProjectRecord | "new">();
  if (!onChange && !id) return null;
  function choose(value?: string) {
    onChange?.(value);
    dialog.current?.close();
  }
  const label = current?.name ?? (id ? "关联项目" : "项目");
  return (
    <>
      <Button
        className="advanced-trigger project-trigger"
        variant="ghost"
        disabled={disabled}
        aria-label={id ? `项目 · ${label}` : "选择项目"}
        title={label}
        onClick={() => {
          setOpen(true);
          catalog.reload();
          dialog.current?.showModal();
        }}
      >
        <Folder size={16} />
        <span>{label}</span>
      </Button>
      {createPortal(
        <dialog
          ref={dialog}
          className="agent-dialog project-dialog"
          aria-label="关联项目"
          onClose={(event) => {
            event.stopPropagation();
            setOpen(false);
            edit(undefined);
          }}
        >
          {!open ? null : catalog.status !== "ready" || (!onChange && !current) ? (
            <>
              <p>{catalog.status === "loading" ? "正在读取项目…" : "无法读取项目，请稍后重试。"}</p>
              <Button variant="outline" onClick={() => dialog.current?.close()}>
                关闭
              </Button>
            </>
          ) : editing || !onChange ? (
            <ProjectForm
              project={editing === "new" ? undefined : (editing ?? current)}
              saved={(item) => {
                catalog.update(item);
                if (editing === "new") choose(item.id);
                else dialog.current?.close();
              }}
              cancel={() => (onChange ? edit(undefined) : dialog.current?.close())}
            />
          ) : (
            <>
              <div className="picker-heading">
                <h2>选择项目</h2>
                <Button variant="ghost" aria-label="关闭" onClick={() => dialog.current?.close()}>
                  <X size={18} />
                </Button>
              </div>
              <p>内置模型会收到项目说明和链接。会话之间不共享消息。</p>
              <div className="project-choice">
                <Button variant="ghost" onClick={() => choose()}>
                  不关联项目{!id && <Check size={16} />}
                </Button>
              </div>
              {catalog.items.map((item) => (
                <div key={item.id} className="project-choice">
                  <Button variant="ghost" onClick={() => choose(item.id)}>
                    {item.name}
                    {id === item.id && <Check size={16} />}
                  </Button>
                  <Button
                    variant="ghost"
                    aria-label={`编辑 ${item.name}`}
                    onClick={() => edit(item)}
                  >
                    <Pencil size={15} />
                  </Button>
                </div>
              ))}
              <Button variant="outline" onClick={() => edit("new")}>
                <Plus size={16} />
                新建项目
              </Button>
            </>
          )}
        </dialog>,
        document.body,
      )}
    </>
  );
}
