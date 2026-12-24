import { type Capabilities, type Identity, type Session, session } from "@navi/protocol";
import { Activity, MessageSquare, PanelLeft, Plus, Search, UserRound } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { api } from "./api";
import { Button } from "./Button";
import { Chat } from "./Chat";
import { Plane } from "./Plane";
import "./style.css";

function activeSession() {
  return session.shape.id.safeParse(location.hash.slice(1)).data ?? "";
}
function App() {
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
  return <Workspace actor={actor} />;
}

function Workspace({ actor }: { actor: Identity }) {
  const local = actor.tenantId === "local";
  const [sessions, setSessions] = useState<Session[]>([]);
  const [active, setActive] = useState(activeSession());
  const [sidebar, showSidebar] = useState(innerWidth > 760);
  const [filter, setFilter] = useState("");
  const [details, toggle] = useState(false);
  const [online, setOnline] = useState<boolean>();
  const [configured, setConfigured] = useState<Capabilities>({ target: null });
  const refresh = useCallback(() => {
    api
      .capabilities()
      .then(setConfigured)
      .catch(() => setConfigured({ target: null }));
    api
      .list()
      .then((data) => {
        setSessions(data);
        setOnline(true);
      })
      .catch(() => setOnline(false));
  }, []);
  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, 15000);
    function change() {
      setActive(activeSession());
    }
    window.addEventListener("hashchange", change);
    return () => {
      clearInterval(timer);
      window.removeEventListener("hashchange", change);
    };
  }, [refresh]);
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
  function select(id: string) {
    toggle(false);
    setFilter("");
    location.hash = id;
    setActive(id);
    if (innerWidth <= 760) showSidebar(false);
  }
  const visible = sessions.filter((session) =>
    session.title.toLowerCase().includes(filter.trim().toLowerCase()),
  );
  const current = sessions.find((item) => item.id === active);
  const title = current?.title || "新会话";
  return (
    <>
      {sidebar && (
        <>
          <button
            type="button"
            aria-label="关闭侧栏"
            className="mask"
            onClick={() => showSidebar(false)}
          />
          <aside>
            <div className="brand">
              <Plane />
              Navi Plane
            </div>
            <Button className="new" onClick={() => select("")}>
              <Plus size={18} />
              新建会话
            </Button>
            <label className="search">
              <Search size={16} />
              <input
                type="search"
                aria-label="搜索会话"
                placeholder="搜索会话"
                value={filter}
                onChange={(event) => setFilter(event.target.value)}
              />
            </label>
            <h2>历史会话</h2>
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
                  <MessageSquare size={16} />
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
      <main>
        <header>
          <Button variant="ghost" aria-label="切换侧栏" onClick={() => showSidebar(!sidebar)}>
            <PanelLeft size={18} />
          </Button>
          <span>{title}</span>
          <div className={online ? "online" : ""}>
            {online ? "服务在线" : online === false ? "连接失败" : "连接中"}
          </div>
          <Button
            variant="ghost"
            aria-controls="execution-info"
            aria-expanded={details}
            onClick={() => toggle(!details)}
          >
            <Activity size={17} />
            执行详情
          </Button>
        </header>
        <Chat
          key={active}
          pendingId={local ? active : JSON.stringify([actor.tenantId, actor.ownerId, active])}
          target={current?.target}
          configured={configured}
          id={active}
          details={details}
          onSent={(id) => {
            refresh();
            select(id);
          }}
        />
      </main>
    </>
  );
}
const root = document.getElementById("root");
if (root) createRoot(root).render(<App />);
