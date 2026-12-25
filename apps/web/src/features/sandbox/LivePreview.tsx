import { previewPort } from "@navi/protocol/public";
import { AppWindow, Monitor, RefreshCw, Smartphone } from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";
import { createPortal } from "react-dom";
import { Button } from "../../shared/ui/Button";
import { ArtifactPanel } from "../artifacts/ArtifactPanel";
import { useArtifactPanel } from "../artifacts/ArtifactWorkspace";
import { useLivePreview } from "./useLivePreview";
import "./live-preview.css";

const messages = {
  loading: "正在检查云沙箱端口…",
  idle: "未发现监听端口。请让 Agent 在沙箱内启动 Web 服务，或指定其他端口。",
  paused: "云沙箱已休眠。请在云沙箱资源中唤醒后重试。",
  disabled: "当前环境未启用实时预览，请使用本机预览网关。",
  unavailable: "云沙箱暂不可用。若实例正在运行，请让 Agent 在沙箱执行一次 Bash 检查服务，再重试。",
  error: "未能安全连接预览服务，请稍后重试。",
  expired: "预览链接已过期。重新检查端口即可继续。",
};

export function LivePreview({ session }: { session: string }) {
  const panel = useArtifactPanel();
  const step = panel.lastBash?.session === session ? panel.lastBash.step : undefined;
  const preview = useLivePreview(session, step);
  const root = document.getElementById("root");
  const open = panel.live === session;
  const request = panel.requestedPort;
  const check = useEffectEvent((port: number) => void preview.check(port));
  useEffect(() => {
    if (open && request) check(request.port);
  }, [request, open]);
  const ready = preview.result?.state === "ready" ? preview.result.port : undefined;
  return (
    <>
      <Button
        className="live-trigger"
        variant="ghost"
        aria-label="实时预览"
        aria-pressed={open && panel.visible}
        title={ready ? `可预览端口 ${ready}` : "实时预览"}
        onClick={() => {
          panel.preview(session);
          if (!preview.result) void preview.check();
        }}
      >
        <AppWindow size={17} />
        <bdi>实时预览{ready ? ` · ${ready}` : ""}</bdi>
        {ready && <i role="status" aria-label={`端口 ${ready} 可预览`} />}
      </Button>
      {open &&
        root &&
        createPortal(
          <PreviewPanel key={request?.port} {...preview} port={request?.port ?? preview.port} />,
          root,
        )}
    </>
  );
}

function PreviewPanel({ result, check, port }: ReturnType<typeof useLivePreview>) {
  const panel = useArtifactPanel();
  const [mobile, narrow] = useState(false);
  const [approved, approve] = useState<number>();
  const [value, edit] = useState(port?.toString() ?? "");
  const [invalid, warn] = useState(false);
  const ready = result?.state === "ready" ? result : undefined;
  const loading = result?.state === "loading";
  const playing = ready && ready.port === approved;
  function retry() {
    void check(ready?.port ?? port);
  }
  return (
    <ArtifactPanel
      title="实时预览"
      minimizeLabel="收起预览"
      close={panel.close}
      minimize={panel.collapse}
      minimized={!panel.visible}
      controls={
        <>
          <div className="artifact-switch">
            <button
              type="button"
              aria-label="自适应宽度"
              title="自适应宽度"
              aria-pressed={!mobile}
              onClick={() => narrow(false)}
            >
              <Monitor size={16} />
            </button>
            <button
              type="button"
              aria-label="手机宽度"
              title="手机宽度"
              aria-pressed={mobile}
              onClick={() => narrow(true)}
            >
              <Smartphone size={16} />
            </button>
          </div>
          <button
            type="button"
            aria-label="刷新预览"
            title="刷新预览"
            disabled={loading}
            onClick={retry}
          >
            <RefreshCw size={16} />
          </button>
        </>
      }
    >
      <form
        className="live-port"
        onSubmit={(event) => {
          event.preventDefault();
          const parsed = previewPort.safeParse(Number(value));
          if (value && (!/^\d+$/.test(value) || !parsed.success)) return warn(true);
          approve(undefined);
          void check(value ? parsed.data : undefined);
        }}
      >
        <label>
          端口{" "}
          <input
            aria-invalid={invalid}
            placeholder="自动"
            inputMode="numeric"
            value={value}
            onChange={(event) => {
              edit(event.target.value);
              warn(false);
            }}
          />
        </label>
        <Button variant="outline" type="submit" disabled={loading}>
          {value ? "检查端口" : "自动检测"}
        </Button>
        {ready && <output>:{ready.port}</output>}
      </form>
      {invalid && (
        <div className="artifact-hint" role="alert">
          请输入 1024–65535 之间的端口，保留端口 49983 除外。
        </div>
      )}
      {playing ? (
        <Frame key={ready.url} url={ready.url} mobile={mobile} />
      ) : (
        <div className="live-notice">
          <AppWindow size={32} aria-hidden />
          {result?.state === "ready" ? (
            <>
              <strong>已发现端口 {result.port}</strong>
              <p>
                沙箱内的 localhost
                只能在沙箱内访问。点击下方按钮即可在此运行应用脚本。请确认来源可信，勿输入密码或密钥。
              </p>
              <Button onClick={() => approve(result.port)}>启动预览</Button>
            </>
          ) : (
            <>
              <p role="status">{messages[result?.state ?? "loading"]}</p>
              {!loading && result?.state !== "disabled" && (
                <Button variant="outline" onClick={retry}>
                  重试
                </Button>
              )}
            </>
          )}
        </div>
      )}
    </ArtifactPanel>
  );
}

function Frame({ url, mobile }: { url: string; mobile: boolean }) {
  const [loading, wait] = useState(true);
  const [slow, delay] = useState(false);
  useEffect(() => {
    if (!loading) return;
    const timer = setTimeout(() => delay(true), 12000);
    return () => clearTimeout(timer);
  }, [loading]);
  return (
    <>
      {loading && (
        <div className="artifact-hint" role="status">
          {slow ? "加载时间较长，请检查服务或刷新预览。" : "正在加载应用…"}
        </div>
      )}
      <div className="live-frame" data-mobile={mobile}>
        <iframe
          title="云沙箱应用"
          sandbox="allow-scripts allow-same-origin allow-forms"
          referrerPolicy="no-referrer"
          src={url}
          onLoad={() => wait(false)}
        />
      </div>
    </>
  );
}
