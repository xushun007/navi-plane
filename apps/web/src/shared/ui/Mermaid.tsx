import { Maximize2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { CopyText } from "./CopyText";

export function Mermaid({ code, running = false }: { code: string; running?: boolean }) {
  const [image, setImage] = useState<string | null>();
  const [source, showSource] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (running) return;
    let active = true;
    async function draw() {
      const { render } = await import("mermaid");
      if (!active) return;
      const { svg } = await render("diagram", code, { config: { securityLevel: "stricter" } });
      // Use an inert image document. Never inject markup or bind diagram actions.
      if (active) setImage(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`);
    }
    void draw().catch(() => {
      if (active) setImage(null);
    });
    return () => {
      active = false;
    };
  }, [code, running]);

  return (
    <div className="mermaid-block">
      <div className="code-bar">
        <span>mermaid</span>
        {image && (
          <>
            <button type="button" onClick={() => showSource(!source)}>
              {source ? "图表" : "源码"}
            </button>
            {!source && (
              <button
                type="button"
                aria-label="放大图表"
                onClick={() => dialog.current?.showModal()}
              >
                <Maximize2 size={14} />
              </button>
            )}
          </>
        )}
        <CopyText text={code} label="复制代码" />
      </div>
      {image === null && <small role="status">图表无法渲染，已显示源码。</small>}
      {!image || source ? (
        <pre>
          <code>{code}</code>
        </pre>
      ) : (
        <>
          <img alt="Mermaid 图表" src={image} onError={() => setImage(null)} />
          <dialog ref={dialog} aria-label="放大图表">
            <button type="button" aria-label="关闭图表" onClick={() => dialog.current?.close()}>
              <X size={18} />
            </button>
            <div>
              <img alt="Mermaid 图表" src={image} />
            </div>
          </dialog>
        </>
      )}
    </div>
  );
}
