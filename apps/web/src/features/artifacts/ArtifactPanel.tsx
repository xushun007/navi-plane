import { Maximize2, Minimize2, PanelRightClose, X } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import "./panel.css";

export type PanelProps = { close: () => void; minimized: boolean; minimize: () => void };
type Props = PanelProps & {
  title: string;
  controls: ReactNode;
  minimizeLabel?: string;
  closeLabel?: string;
  children: ReactNode;
};

export function ArtifactPanel({
  close,
  minimized,
  minimize,
  closeLabel = "关闭预览",
  minimizeLabel = "收起文件",
  title,
  controls,
  children,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [full, expand] = useState(false);
  const [narrow, setNarrow] = useState(innerWidth < 880);
  const [width, resize] = useState(52);
  const modal = full || narrow;
  useEffect(() => {
    const query = matchMedia("(max-width: 879px)");
    function update() {
      setNarrow(query.matches);
    }
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  useEffect(() => {
    const element = dialog.current;
    if (!element || minimized) return;
    if (modal) element.showModal();
    else element.show();
    return () => element.close();
  }, [minimized, modal]);
  function setWidth(next: number) {
    resize((Math.max(420, Math.min(next, innerWidth - 390)) * 100) / innerWidth);
  }
  function handleEscape() {
    if (full && !narrow) expand(false);
    else close();
  }
  return (
    <dialog
      ref={dialog}
      className="artifact-dialog"
      aria-label={title}
      data-modal={modal}
      style={modal ? undefined : { width: `clamp(420px, ${width}vw, 100vw - 390px)` }}
      onCancel={(event) => {
        event.preventDefault();
        handleEscape();
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape" && !modal) {
          event.preventDefault();
          handleEscape();
        }
      }}
    >
      {!modal && (
        <button
          type="button"
          className="artifact-divider"
          title="拖动或使用左右方向键调整宽度，双击恢复默认"
          aria-label="调整文件面板宽度"
          onPointerDown={(event) => {
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onPointerMove={(event) => {
            if (event.currentTarget.hasPointerCapture(event.pointerId))
              setWidth(innerWidth - event.clientX);
          }}
          onDoubleClick={() => resize(52)}
          onKeyDown={(event) => {
            if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
              event.preventDefault();
              setWidth((dialog.current?.offsetWidth ?? 0) + (event.key === "ArrowLeft" ? 32 : -32));
            }
          }}
        />
      )}
      <div className="artifact-tools artifact-heading">
        <strong title={title}>{title}</strong>
        {controls}
        <button
          type="button"
          onClick={minimize}
          aria-label={minimizeLabel}
          title={`${minimizeLabel}，返回对话`}
        >
          <PanelRightClose size={17} />
        </button>
        {!narrow && (
          <button
            type="button"
            onClick={() => expand(!full)}
            aria-label={full ? "退出全屏" : "全屏"}
            title={full ? "退出全屏" : "全屏"}
          >
            {full ? <Minimize2 size={17} /> : <Maximize2 size={17} />}
          </button>
        )}
        <button type="button" onClick={close} aria-label={closeLabel} title={closeLabel}>
          <X size={19} />
        </button>
      </div>
      {children}
    </dialog>
  );
}
