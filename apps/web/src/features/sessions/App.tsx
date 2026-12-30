import type { Capabilities, Identity, Session } from "@navi/protocol/public";
import {
  Activity,
  FolderOpen,
  ListChecks,
  PanelLeft,
  Search,
  SquarePen,
  UserRound,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../shared/api/api";
import { activeSession, sessionPath } from "../../shared/sessionPath";
import { Button } from "../../shared/ui/Button";
import { Plane } from "../../shared/ui/Plane";
import "../../shared/ui/centers.css";
import { ArtifactWorkspace, useArtifactPanel } from "../artifacts/ArtifactWorkspace";
import { CapabilityCenter } from "../capabilities/CapabilityCenter";
import { Chat } from "../chat/Chat";
import { ProjectProvider, useProjects } from "../project-context/ProjectPicker";
import { LivePreview } from "../sandbox/LivePreview";
import { SandboxButton } from "../sandbox/SandboxButton";
import { TaskCenter } from "../tasks/TaskCenter";

import { SessionIcon, useAttention } from "./attention";

export function App() {
  const [actor, setActor] = useState<Identity | null>();
  useEffect(() => {
    api
      .me()
      .then(setActor)
      .catch(() => setActor(null));
  }, []);
  if (actor === undefined)
    return (
      <div className="loading" role="status">
        正在连接…
      </div>
    );
  if (!actor)
    return (
      <div className="loading" role="alert">
        无法确认身份，请检查服务或登录信息。{" "}
        <Button variant="outline" onClick={() => location.reload()}>
          重新连接
        </Button>
      </div>
    );
  return (
    <ArtifactWorkspace>
      <ProjectProvider>
        <Workspace actor={actor} />
      </ProjectProvider>
    </ArtifactWorkspace>
  );
}

function Workspace({ actor }: { actor: Identity }) {
  const panel = useArtifactPanel();
  const closePanel = panel.close;
  const [overlay, setOverlay] = useState(false);
  const local = actor.tenantId === "local";
  const [sessions, setSessions] = useState<Session[]>([]);
  const [delivery, focusDelivery] = useState<{ runId: string }>();
  const [active, setActive] = useState(activeSession);
  const [tasks, showTasks] = useState(false);
  const { seen, onDisplayed, initialize } = useAttention(actor);
  const [sidebar, showSidebar] = useState(innerWidth > 760);
  useEffect(() => {
    const compact = matchMedia("(max-width: 760px)");
    function update() {
      if (compact.matches) showSidebar(false);
      setOverlay(false);
    }
    compact.addEventListener("change", update);
    return () => compact.removeEventListener("change", update);
  }, []);
  const search = useRef<HTMLInputElement>(null);
  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (
        !(event.ctrlKey || event.metaKey) ||
        event.key.toLowerCase() !== "k" ||
        event.altKey ||
        event.shiftKey ||
        event.isComposing ||
        document.querySelector("dialog:modal")
      )
        return;
      event.preventDefault();
      if (panel.visible) setOverlay(true);
      else showSidebar(true);
      requestAnimationFrame(() => {
        search.current?.focus();
        search.current?.select();
      });
    }
    document.addEventListener("keydown", shortcut);
    return () => document.removeEventListener("keydown", shortcut);
  }, [panel.visible]);
  const [filter, setFilter] = useState("");
  const [details, toggle] = useState(false);
  const [online, setOnline] = useState<boolean>();
  const [configured, setConfigured] = useState<Capabilities>({ target: null });
  const revision = useRef(0);
  const refreshCapabilities = useCallback(async () => {
    const request = ++revision.current;
    const next = await api.capabilities().catch(() => ({ target: null }));
    if (request === revision.current) setConfigured(next);
  }, []);
  const listing = useRef(0);
  const refresh = useCallback(() => {
    const request = ++listing.current;
    void refreshCapabilities();
    api
      .list()
      .then((data) => {
        if (request !== listing.current) return;
        initialize(data);
        setSessions(data);
        setOnline(true);
      })
      .catch(() => {
        if (request === listing.current) setOnline(false);
      });
  }, [refreshCapabilities, initialize]);
  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, 15000);
    return () => clearInterval(timer);
  }, [refresh]);
  useEffect(() => {
    function change() {
      const next = activeSession();
      if (next === active) return;
      if (!closePanel()) {
        history.replaceState(null, "", sessionPath(active));
        return;
      }
      focusDelivery(undefined);
      setActive(next);
    }
    window.addEventListener("popstate", change);
    return () => {
      window.removeEventListener("popstate", change);
    };
  }, [active, closePanel]);
  useEffect(() => {
    if (!details) return;
    function close(event: KeyboardEvent) {
      if (event.key === "Escape") toggle(false);
    }
    function outside(event: PointerEvent) {
      if (
        event.target instanceof Element &&
        !event.target.closest('.details,[aria-controls="execution-info"]')
      )
        toggle(false);
    }
    document.addEventListener("keydown", close);
    document.addEventListener("pointerdown", outside);
    return () => {
      document.removeEventListener("keydown", close);
      document.removeEventListener("pointerdown", outside);
    };
  }, [details]);
  function select(id: string, runId?: string, replace = false) {
    if (id !== active && !closePanel()) return;
    setOverlay(false);
    toggle(false);
    setFilter("");
    focusDelivery(runId ? { runId } : undefined);
    const path = sessionPath(id);
    if (location.pathname !== path) {
      if (replace) history.replaceState(null, "", path);
      else history.pushState(null, "", path);
    }
    setActive(id);
    if (innerWidth <= 760) showSidebar(false);
  }
  const projects = useProjects();
  const visible = sessions.filter((session) =>
    [
      session.title,
      projects.find(session.projectId)?.name,
      session.target?.agent?.name,
      session.target?.model,
    ].some((value) => value?.toLowerCase().includes(filter.trim().toLowerCase())),
  );
  const current = sessions.find((item) => item.id === active);
  const title = current?.title || "新会话";
  return (
    <>
      {(panel.visible ? overlay : sidebar) && (
        <>
          <button
            type="button"
            aria-label="关闭侧栏"
            className="mask"
            onClick={() => (panel.visible ? setOverlay(false) : showSidebar(false))}
          />
          <aside>
            <div className="brand">
              <Plane />
              Navi Plane
            </div>
            <Button variant="ghost" className="new" onClick={() => select("")}>
              <SquarePen size={17} />
              新建会话
            </Button>
            <Button variant="ghost" className="task-open" onClick={() => showTasks(true)}>
              <ListChecks size={17} />
              任务中心
            </Button>
            <CapabilityCenter
              sessionRef={current?.target?.ref}
              config={configured}
              refresh={refreshCapabilities}
            />
            <label className="search">
              <Search size={16} />
              <input
                ref={search}
                type="search"
                aria-keyshortcuts="Control+k Meta+k"
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing) return;
                  if (event.key === "Enter" && filter.trim() && visible[0]) select(visible[0].id);
                  if (event.key === "Escape") {
                    event.preventDefault();
                    if (filter) setFilter("");
                    else search.current?.blur();
                  }
                }}
                aria-label="搜索会话"
                placeholder="搜索会话"
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
              />
              {!filter && (
                <kbd aria-hidden>{/Mac/.test(navigator.platform) ? "⌘ K" : "Ctrl K"}</kbd>
              )}
            </label>
            <h2>{filter.trim() ? `搜索结果 · ${visible.length}` : "最近会话"}</h2>
            <nav>
              {visible.length === 0 && <small>{filter ? "没有匹配的会话" : "暂无历史会话"}</small>}
              {visible.map((item) => (
                <Button
                  key={item.id}
                  title={item.title}
                  aria-current={item.id === active ? "page" : undefined}
                  variant="ghost"
                  className={item.id === active ? "selected" : ""}
                  onClick={() => select(item.id)}
                >
                  <SessionIcon latest={item.latest} seen={seen?.[item.id]} online={online} />
                  <span>{item.title}</span>
                </Button>
              ))}
            </nav>
            <div className="profile">
              <UserRound size={17} />
              <span className="owner" title={actor.ownerId}>
                {local ? "本地用户" : actor.ownerId}
              </span>
              <small title={actor.tenantId}>{local ? "Local" : actor.tenantId}</small>
            </div>
          </aside>
        </>
      )}
      {tasks && (
        <TaskCenter
          sessions={sessions}
          target={configured.target}
          select={(id, runId) => {
            refresh();
            select(id, runId);
          }}
          close={() => showTasks(false)}
        />
      )}
      <main>
        <header>
          <Button
            variant="ghost"
            aria-label="切换侧栏"
            onClick={() => (panel.visible ? setOverlay(!overlay) : showSidebar(!sidebar))}
          >
            <PanelLeft size={18} />
          </Button>
          <span>{title}</span>
          {(current?.target?.sandbox || current?.target?.agent?.tools.includes("bash")) && (
            <Button
              variant="ghost"
              aria-label="工作区"
              title="查看沙箱文件 /work"
              aria-pressed={panel.workspace === active && panel.visible}
              onClick={() => panel.browse(active)}
            >
              <FolderOpen size={17} />
              工作区
            </Button>
          )}
          {current?.target?.cloud && <LivePreview key={`preview-${active}`} session={active} />}
          {current?.target?.cloud && <SandboxButton key={active} sessionId={active} />}
          {panel.minimized && (
            <Button variant="outline" title={panel.minimized} onClick={panel.restore}>
              返回文件
            </Button>
          )}
          <div className={online ? "online" : ""}>
            {online ? "服务在线" : online === false ? "连接失败" : "连接中"}
          </div>
          {active && (
            <Button
              variant="ghost"
              aria-controls="execution-info"
              aria-expanded={details}
              onClick={() => toggle(!details)}
            >
              <Activity size={17} />
              执行详情
            </Button>
          )}
        </header>
        <Chat
          listedRun={current?.latest?.id}
          onDisplayed={tasks || overlay || (sidebar && innerWidth <= 760) ? undefined : onDisplayed}
          delivery={delivery}
          key={active}
          pendingId={local ? active : JSON.stringify([actor.tenantId, actor.ownerId, active])}
          boundProjectId={current?.projectId}
          pinned={current?.personalSkills ?? undefined}
          target={current?.target}
          configured={configured}
          id={active}
          details={details}
          onSent={(id) => {
            refresh();
            // A late receipt must not reopen a conversation the user left.
            if (activeSession() === active) select(id, undefined, !active);
          }}
        />
      </main>
    </>
  );
}
