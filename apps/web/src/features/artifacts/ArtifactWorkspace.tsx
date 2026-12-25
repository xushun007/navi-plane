import type { FileInfo } from "@navi/protocol/public";
import {
  createContext,
  lazy,
  type ReactNode,
  Suspense,
  useCallback,
  useContext,
  useState,
} from "react";
import { ProjectVersions } from "../projects/ProjectVersions";
import { DocumentViewer } from "./DocumentViewer";
import { isHtmlArtifact } from "./readSource";
import { VersionViewer } from "./VersionViewer";

const ChangesPanel = lazy(() => import("../workspace/ChangesPanel"));
const WorkspacePanel = lazy(() => import("../workspace/WorkspacePanel"));
type Document = { file: FileInfo; href: string; project?: FileInfo[]; sourceFile?: string };
export type ArtifactSelection = Document & {
  fileId: string;
  baseId: string;
  version: number;
  latest: boolean;
};

const Selection = createContext<ArtifactSelection | null>(null);
const Panel = createContext<{
  visible: boolean;
  changes: (url: string, path?: string) => void;
  workspace?: string;
  live?: string;
  requestedPort?: { port: number };
  preview: (id: string, port?: number) => void;
  collapse: () => void;
  lastBash?: { session: string; step: string };
  syncBash: (value: { session: string; step: string }) => void;
  browse: (id: string) => void;
  sync: (revision: string) => void;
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
  const [navigation, navigate] = useState(0);
  const [workspace, browse] = useState<string>();
  const [comparison, compare] = useState<{ url: string; path?: string }>();
  const [requestedPort, requestPort] = useState<{ port: number }>();
  const [live, preview] = useState<string>();
  const [lastBash, syncBash] = useState<{ session: string; step: string }>();
  const [revision, sync] = useState("");
  const close = useCallback(() => {
    compare(undefined);
    requestPort(undefined);
    preview(undefined);
    browse(undefined);
    select(null);
    setDocument(undefined);
    minimize(false);
    return true;
  }, []);

  function open(doc: Document) {
    if (document?.file.id === doc.file.id && !!document.project === !!doc.project) {
      if (doc.project) {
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
          changes: (url, path) => {
            close();
            compare({ url, path });
          },
          visible: !!(comparison || document || workspace || live) && !minimized,
          live,
          requestedPort,
          preview: (id, port) => {
            if (live === id) minimize(false);
            else if (close()) preview(id);
            if (port) requestPort({ port });
          },
          collapse: () => minimize(true),
          lastBash,
          syncBash,
          workspace,
          sync,
          browse: (id) => {
            if (workspace === id) minimize(false);
            else if (close()) browse(id);
          },
          minimized: minimized ? (comparison ? "工作区变更" : document?.file.name) : undefined,
          open,
          close,
          restore: () => minimize(false),
        }}
      >
        <Selection.Provider value={selection}>{children}</Selection.Provider>
      </Panel.Provider>
      {comparison ? (
        <Suspense fallback={<div role="status">正在加载变更…</div>}>
          <ChangesPanel
            key={comparison.url}
            {...comparison}
            close={close}
            minimized={minimized}
            minimize={() => minimize(true)}
          />
        </Suspense>
      ) : workspace ? (
        <Suspense fallback={<div role="status">正在加载工作区…</div>}>
          <WorkspacePanel
            key={workspace}
            id={workspace}
            revision={revision}
            close={close}
            minimized={minimized}
            minimize={() => minimize(true)}
          />
        </Suspense>
      ) : document && !document.project && !isHtmlArtifact(document.file) ? (
        <DocumentViewer
          key={document.file.id}
          {...document}
          close={close}
          minimized={minimized}
          minimize={() => minimize(true)}
        />
      ) : document?.project ? (
        <ProjectVersions
          onSelection={select}
          key={document.file.id}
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
