import { type Session, session, type Target } from "@navi/protocol";
import { Activity, MessageSquare, PanelLeft, Plus, UserRound } from "lucide-react";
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
  const [sessions, setSessions] = useState<Session[]>([]);
  const [active, setActive] = useState(activeSession());
  const [sidebar, showSidebar] = useState(innerWidth > 760);
  const [details, toggle] = useState(false);
  const [online, setOnline] = useState<boolean>();
  const [configured, setConfigured] = useState<Target>(null);
  const refresh = useCallback(() => {
    api
      .capabilities()
      .then((data) => setConfigured(data.target))
      .catch(() => setConfigured(null));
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
  function select(id: string) {
    location.hash = id;
    setActive(id);
    if (innerWidth <= 760) showSidebar(false);
  }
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
            <h2>历史会话</h2>
            <nav>
              {sessions.length === 0 && <small>暂无历史会话</small>}
              {sessions.map((item) => (
                <Button
                  key={item.id}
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
              本地用户<small>Local</small>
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
            {online ? "控制面在线" : online === false ? "连接失败" : "连接中"}
          </div>
          <Button variant="ghost" aria-pressed={details} onClick={() => toggle(!details)}>
            <Activity size={17} />
            执行详情
          </Button>
        </header>
        <Chat
          key={active}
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
