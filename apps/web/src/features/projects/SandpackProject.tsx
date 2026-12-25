import {
  FileTabs,
  SandpackCodeEditor,
  SandpackProvider,
  useActiveCode,
  useSandpack,
} from "@codesandbox/sandpack-react";
import { fileName } from "@navi/protocol/public";
import { useLayoutEffect, useRef, useState } from "react";
import "../artifacts/panel.css";

type SourceProps = {
  onActive: (name: string) => void;
  onChange?: (name: string, code: string) => void;
  saving: boolean;
};

export function SandpackProject({
  files,
  sourceFile,
  ...props
}: SourceProps & {
  files: Record<string, string>;
  sourceFile?: string;
}) {
  // Seed only once so editor changes do not reinitialize Sandpack or reset undo history.
  const [project] = useState(() => {
    const entries = Object.entries(files);
    if (!entries.length || entries.some(([name]) => !fileName.safeParse(name).success)) return;
    // Keep even a malformed package.json as literal source, outside Sandpack's root manifest.
    const paths = entries.map(([name]) => `/project/${name}`);
    return {
      files: Object.fromEntries(entries.map(([, code], index) => [paths[index], { code }])),
      paths,
      active:
        paths.find((path) => path === `/project/${sourceFile}`) ??
        paths.find((path) => /\/(App|main)\.[jt]sx$/i.test(path)) ??
        paths.find((path) => path.endsWith("/index.html")) ??
        paths[0],
    };
  });

  if (!project) return <p role="alert">项目为空或文件名无效，无法查看源码。</p>;
  return (
    <section className="artifact-live" aria-label="项目源码">
      <SandpackProvider
        template="static"
        files={project.files}
        options={{
          autorun: false,
          externalResources: [],
          visibleFiles: project.paths,
          activeFile: project.active,
          initMode: "immediate",
        }}
      >
        <Source {...props} />
      </SandpackProvider>
    </section>
  );
}

function Source({ onActive, onChange, saving }: SourceProps) {
  const { sandpack } = useSandpack();
  const { code } = useActiveCode();
  const name = sandpack.activeFile.slice("/project/".length);
  useLayoutEffect(() => {
    onActive(name);
    onChange?.(name, code);
  }, [name, code, onActive, onChange]);
  if (!onChange) return <ReadOnlySource />;
  return (
    <SandpackCodeEditor
      readOnly={saving}
      showLineNumbers
      showRunButton={false}
      wrapContent
      showTabs
      initMode="immediate"
    />
  );
}

// Sandpack's static highlighter can omit trailing unstyled text. Prefer exact source.
function ReadOnlySource() {
  const { code } = useActiveCode();
  const view = useRef<HTMLDivElement>(null);
  const [plain, setPlain] = useState<string>();
  useLayoutEffect(() => {
    if (view.current && view.current.querySelector("code")?.textContent !== code) setPlain(code);
  }, [code]);
  if (plain === code)
    return (
      <>
        <FileTabs />
        <pre
          role="tabpanel"
          style={{
            overflow: "auto",
            whiteSpace: "pre-wrap",
            overflowWrap: "anywhere",
            padding: 12,
          }}
        >
          <code>{code}</code>
        </pre>
      </>
    );
  return (
    <div ref={view} style={{ display: "contents" }}>
      <SandpackCodeEditor
        readOnly
        showReadOnly={false}
        showTabs
        wrapContent
        showRunButton={false}
      />
    </div>
  );
}
