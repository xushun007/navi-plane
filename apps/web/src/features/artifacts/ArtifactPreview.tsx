import { Code2, Eye, Play, RotateCcw, Square } from "lucide-react";
import { useEffect, useState } from "react";
import { HighlightedCode } from "../../shared/code/HighlightedCode";
import { interactivePreview } from "./interactivePreview";
import type { staticPreview } from "./staticPreview";
import "./artifact.css";

type Mode = "static" | "confirm" | "interactive" | "source";

export function StaticView({ source, compact = false }: { source: string; compact?: boolean }) {
  const [preview, setPreview] = useState<ReturnType<typeof staticPreview> | null>();
  useEffect(() => {
    let active = true;
    import("./staticPreview")
      .then(({ staticPreview }) => {
        if (active) setPreview(staticPreview(source));
      })
      .catch(() => {
        if (active) setPreview(null);
      });
    return () => {
      active = false;
    };
  }, [source]);
  if (preview === undefined) return <p role="status">正在生成静态预览…</p>;
  if (!preview) return <p role="alert">无法生成静态预览，请查看源码或下载原文件。</p>;
  return (
    <>
      {!compact && (
        <div className="artifact-hint">
          {!preview.visible ? "未检测到静态文本或图片，预览可能为空。 " : ""}
          {preview.dynamic ? "包含脚本或 Canvas，静态模式下动态内容无法预览。 " : ""}
          静态预览已禁用脚本、外部资源和链接。下载后请先检查源码。
        </div>
      )}
      <iframe title="HTML 静态预览" sandbox="" referrerPolicy="no-referrer" srcDoc={preview.html} />
    </>
  );
}

type PreviewProps = { source: string; embedded?: "html" | "react" };

function Preview({ source, embedded }: PreviewProps) {
  const [mode, setMode] = useState<Mode>("static");
  const [instance, reset] = useState(0);
  const running = mode === "interactive";
  return (
    <>
      <div className="artifact-tools artifact-modes">
        {embedded ? (
          <span style={{ marginRight: "auto" }}>{embedded === "react" ? "React" : "HTML"}</span>
        ) : (
          <div className="artifact-switch">
            <button
              type="button"
              aria-pressed={mode === "static"}
              onClick={() => setMode("static")}
            >
              <Eye size={16} />
              预览
            </button>
            <button
              type="button"
              aria-pressed={mode === "source"}
              onClick={() => setMode("source")}
            >
              <Code2 size={16} />
              源码
            </button>
          </div>
        )}
        {running ? (
          <>
            <button type="button" onClick={() => reset(instance + 1)}>
              <RotateCcw size={15} />
              重置
            </button>
            <button type="button" onClick={() => setMode("static")}>
              <Square size={15} />
              停止运行
            </button>
          </>
        ) : (
          mode !== "confirm" && (
            <button className="artifact-run" type="button" onClick={() => setMode("confirm")}>
              <Play size={15} />
              运行交互预览
            </button>
          )
        )}
      </div>
      {mode === "static" &&
        (embedded === "react" ? (
          <p className="artifact-hint">
            点击「运行交互预览」并确认后，即可在沙箱内查看 React 组件。
          </p>
        ) : (
          <StaticView source={source} />
        ))}
      {mode === "source" && (
        <pre>
          <HighlightedCode source={source} name="index.html" />
        </pre>
      )}
      {mode === "confirm" && (
        <section className="artifact-consent" aria-label="运行确认">
          <h3>允许这个版本运行 JavaScript？</h3>
          <p>
            只运行你信任的代码。脚本可绘制
            Canvas、读取预览区内的输入，也可能让页面卡顿。沙箱会限制网络访问，但不能保证完全离线。请勿输入密码或敏感数据。
          </p>
          <p>切换到静态预览、源码或关闭窗口会停止运行并清空状态。</p>
          <div>
            <button type="button" onClick={() => setMode("static")}>
              取消
            </button>
            <button type="button" className="artifact-run" onClick={() => setMode("interactive")}>
              确认运行
            </button>
          </div>
        </section>
      )}
      {running && (
        <>
          <div className="artifact-hint" role="status">
            正在运行文件中的脚本 · 不要输入密码或敏感信息
          </div>
          <iframe
            key={instance}
            title="HTML 交互预览"
            sandbox="allow-scripts"
            referrerPolicy="no-referrer"
            {...{ credentialless: true }}
            allow="camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'; display-capture 'none'; fullscreen 'none'; payment 'none'"
            srcDoc={interactivePreview(source)}
          />
        </>
      )}
    </>
  );
}

export function ArtifactPreview(props: PreviewProps) {
  // An edit must never inherit a previous document's consent.
  return <Preview key={props.source} {...props} />;
}
