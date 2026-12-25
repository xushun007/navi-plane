import type { FileInfo } from "@navi/protocol/public";
import { createContext, type ReactNode, useCallback, useContext, useState } from "react";
import { ProjectVersions } from "../projects/ProjectVersions";
import type { ProjectStatus } from "../projects/ProjectViewer";
import { MarkdownViewer } from "./MarkdownViewer";
import { isMarkdown } from "./readSource";
import { VersionViewer } from "./VersionViewer";

type Document = { file: FileInfo; href: string; project?: FileInfo[]; sourceFile?: string };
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
  const [projectStatus, setProjectStatus] = useState<ProjectStatus>();
  const [navigation, navigate] = useState(0);
  const dirty = selection?.dirty || projectStatus?.dirty;
  const saving = selection?.saving || projectStatus?.saving;
  const close = useCallback(() => {
    if (saving || (dirty && !window.confirm("放弃未保存的修改？"))) return false;
    setProjectStatus(undefined);
    select(null);
    setDocument(undefined);
    minimize(false);
    return true;
  }, [dirty, saving]);

  function open(doc: Document) {
    if (document?.file.id === doc.file.id && !!document.project === !!doc.project) {
      if (doc.project && !saving) {
        setDocument(doc);
        navigate((n) => n + 1);
      }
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
      {document && isMarkdown(document.file.name) ? (
        <MarkdownViewer
          key={document.file.id}
          {...document}
          close={close}
          minimized={minimized}
          minimize={() => minimize(true)}
        />
      ) : document?.project ? (
        <ProjectVersions
          status={projectStatus}
          onSelection={select}
          key={document.file.id}
          onStatus={setProjectStatus}
          navigation={navigation}
          sourceFile={document.sourceFile}
          file={document.file}
          href={document.href}
          project={document.project}
          close={close}
          minimized={minimized}
          minimize={() => minimize(true)}
        />
      ) : (
        document && (
          <VersionViewer
            key={document.file.id}
            {...document}
            close={close}
            minimized={minimized}
            minimize={() => minimize(true)}
            select={select}
          />
        )
      )}
    </>
  );
}
