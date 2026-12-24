import type { FileInfo } from "@navi/protocol";
import { createContext, type ReactNode, useCallback, useContext, useState } from "react";
import { VersionViewer } from "./VersionViewer";

type Document = { file: FileInfo; href: string };
export type ArtifactSelection = Document & {
  fileId: string;
  baseId: string;
  version: number;
  latest: boolean;
  dirty: boolean;
  saving: boolean;
};

const Selection = createContext<ArtifactSelection | null>(null);
const Panel = createContext<{
  visible: boolean;
  minimized?: string;
  open: (doc: Document) => void;
  close: () => boolean;
  restore: () => void;
} | null>(null);

export function useArtifactSelection() {
  return useContext(Selection);
}

export function useArtifactPanel() {
  const panel = useContext(Panel);
  if (!panel) throw new Error("Missing artifact workspace");
  return panel;
}

export function ArtifactWorkspace({ children }: { children: ReactNode }) {
  const [document, setDocument] = useState<Document>();
  const [minimized, minimize] = useState(false);
  const [selection, select] = useState<ArtifactSelection | null>(null);
  const close = useCallback(() => {
    if (selection?.saving || (selection?.dirty && !window.confirm("放弃未保存的修改？")))
      return false;
    select(null);
    setDocument(undefined);
    minimize(false);
    return true;
  }, [selection?.dirty, selection?.saving]);

  function open(doc: Document) {
    if (document?.file.id === doc.file.id) {
      minimize(false);
      return;
    }
    if (close()) setDocument(doc);
  }

  return (
    <>
      <Panel.Provider
        value={{
          visible: !!document && !minimized,
          minimized: minimized ? document?.file.name : undefined,
          open,
          close,
          restore: () => minimize(false),
        }}
      >
        <Selection.Provider value={selection}>{children}</Selection.Provider>
      </Panel.Provider>
      {document && (
        <VersionViewer
          key={document.file.id}
          {...document}
          close={close}
          minimized={minimized}
          minimize={() => minimize(true)}
          select={select}
        />
      )}
    </>
  );
}
