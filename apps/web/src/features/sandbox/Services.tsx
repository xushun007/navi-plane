import { type ServiceAction, type ServiceInfo, serviceReply } from "@navi/protocol/public";
import { AppWindow, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "../../shared/ui/Button";
import { useArtifactPanel } from "../artifacts/ArtifactWorkspace";
import "./services.css";

type Props = { session: string; id: string; locked: boolean; close: () => void };
type List = { services: ServiceInfo[]; truncated: boolean };

export function Services({ session, id, locked, close }: Props) {
  const panel = useArtifactPanel();
  const [list, show] = useState<List>();
  const [pending, wait] = useState<ServiceAction["action"]>();
  const [logs, view] = useState<{ port: number; text: string }>();
  const [choice, choose] = useState<ServiceInfo>();
  const [message, notify] = useState("");
  const [error, fail] = useState("");
  const request = useRef<AbortController | null>(null);
  const load = useCallback(
    async (command: ServiceAction) => {
      if (request.current) return;
      const ctrl = new AbortController();
      request.current = ctrl;
      const mutation = command.action === "start" || command.action === "stop";
      wait(command.action);
      choose(undefined);
      notify("");
      fail("");
      if (command.action !== "logs") view(undefined);
      const signal = AbortSignal.any([ctrl.signal, AbortSignal.timeout(45000)]);
      async function invoke(body: ServiceAction) {
        const res = await fetch(`/v1/sessions/${session}/sandbox/services`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
          cache: "no-store",
          signal,
        });
        if (res.status === 409) return { state: "conflict" } as const;
        if (!res.ok) throw Error();
        return serviceReply.parse(await res.json());
      }
      let confirmed = false;
      try {
        let result = await invoke(command);
        if (ctrl.signal.aborted) return;
        if (result.state === "started" || result.state === "stopped") {
          confirmed = true;
          notify(
            result.state === "started"
              ? "已提交启动，刷新列表确认端口是否就绪。"
              : "已停止托管服务。",
          );
          show(undefined);
          result = await invoke({ action: "list", id });
        }
        if (ctrl.signal.aborted) return;
        if (result.state === "ready") show(result);
        else if (result.state === "logs" && command.action === "logs")
          view({ port: command.port, text: result.log });
        else if (result.state === "conflict")
          fail("会话忙、脚本或服务已变化。请刷新状态并核对工作区。");
        else if (result.state === "unknown") fail("操作结果待核实，请刷新列表，勿重复提交。");
        else fail("服务暂不可用。若运行节点已重启，请先用 Bash 或终端重新连接。");
      } catch {
        if (!ctrl.signal.aborted)
          fail(
            mutation && !confirmed ? "操作结果未知，请刷新列表确认。" : "读取失败，请刷新后重试。",
          );
      } finally {
        if (request.current === ctrl) {
          request.current = null;
          wait(undefined);
        }
      }
    },
    [session, id],
  );
  useEffect(() => {
    void load({ action: "list", id });
    return () => {
      request.current?.abort();
      request.current = null;
    };
  }, [load, id]);
  return (
    <section className="services" aria-label="沙箱服务">
      <div className="service-row">
        <strong>服务与监听端口</strong>
        <Button
          variant="ghost"
          aria-label="刷新服务列表"
          disabled={!!pending}
          onClick={() => load({ action: "list", id })}
        >
          <RefreshCw size={15} />
          刷新
        </Button>
      </div>
      {pending && (
        <p role="status">
          {
            {
              list: "正在检查监听端口…",
              logs: "正在读取日志…",
              start: "正在启动…",
              stop: "正在停止…",
            }[pending]
          }
        </p>
      )}
      {message && <p role="status">{message}</p>}
      {error && <div role="alert">{error}</div>}
      {locked && <p>会话忙或状态待核实，暂不可启停。</p>}
      {list?.services.length === 0 && <p>没有发现服务。让 Agent 在沙箱中启动一个网页应用。</p>}
      {list?.services.map((item) => {
        const { port, state, listening, pid } = item;
        const running = state === "running";
        return (
          <div className="service-item" key={port}>
            <div className="service-row">
              <strong>:{port}</strong>
              <span data-live={listening}>
                {listening ? "监听中" : running ? "尚未监听" : "未运行"}
              </span>
              {pid && <small>PID {pid}</small>}
            </div>
            <p>{state === "external" ? "非托管 · 仅查看端口" : `.navi/services/${port}.sh`}</p>
            {state === "stopped" && listening && <p>端口被其他进程占用</p>}
            <div className="service-row">
              {listening && (
                <Button
                  variant="ghost"
                  disabled={!!pending}
                  onClick={() => {
                    close();
                    panel.preview(session, port);
                  }}
                >
                  <AppWindow size={15} />
                  预览
                </Button>
              )}
              {state !== "external" && (
                <>
                  <Button
                    variant="ghost"
                    disabled={!!pending}
                    onClick={() => load({ action: "logs", id, port })}
                  >
                    日志
                  </Button>
                  <Button
                    variant="ghost"
                    disabled={locked || !!pending || !!error || (!running && listening)}
                    onClick={() => choose(item)}
                  >
                    {running ? "停止" : "启动"}
                  </Button>
                </>
              )}
            </div>
            {choice === item && (
              <div className="service-confirm">
                <p>
                  {running
                    ? `停止端口 ${port} 对应的托管服务及子进程？`
                    : `将执行 /work/.navi/services/${port}.sh，请先核对脚本。服务使用沙箱当前文件，若刚恢复快照，请先让 Agent 执行 Bash 同步。`}
                </p>
                <Button variant="ghost" onClick={() => choose(undefined)}>
                  取消
                </Button>
                <Button
                  disabled={locked || !!pending}
                  onClick={() =>
                    load({ id, action: running ? "stop" : "start", port, revision: item.revision })
                  }
                >
                  确认{running ? "停止" : "启动"}
                </Button>
              </div>
            )}
            {logs?.port === port && (
              <>
                <pre role="log" aria-label={`端口 ${port} 最近日志`}>
                  {logs.text || "暂无日志"}
                </pre>
                <div className="service-row">
                  <small>最近 80 条 · 内容可能截断</small>
                  <Button
                    variant="ghost"
                    disabled={!!pending}
                    onClick={() => load({ action: "logs", id, port })}
                  >
                    刷新日志
                  </Button>
                  <Button variant="ghost" onClick={() => view(undefined)}>
                    收起
                  </Button>
                </div>
              </>
            )}
          </div>
        );
      })}
      {list?.truncated && <p>仅展示前 64 个端口。</p>}
      <p>启停仅适用于 Navi 托管服务。休眠或释放后，服务可能需要重新启动。</p>
    </section>
  );
}
