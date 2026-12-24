import {
  FileTabs,
  SandpackCodeEditor,
  SandpackProvider,
  useActiveCode,
} from "@codesandbox/sandpack-react";
import { fileName } from "@navi/protocol";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import "./panel.css";

export function SandpackProject({
  files,
  sourceFile,
}: {
  files: Record<string, string>;
  sourceFile?: string;
}) {
  const project = useMemo(() => {
    const entries = Object.entries(files);
    if (!entries.length || entries.some(([name]) => !fileName.safeParse(name).success)) return;
    // Keep even a malformed package.json as literal source, outside Sandpack's root manifest.
    const paths = entries.map(([name]) => `/project/${name}`);
    return {
      files: Object.fromEntries(
        entries.map(([, code], index) => [paths[index], { code, readOnly: true }]),
      ),
      paths,
      active:
        paths.find((path) => path === `/project/${sourceFile}`) ??
        paths.find((path) => /\/(App|main)\.[jt]sx$/i.test(path)) ??
        paths.find((path) => path.endsWith("/index.html")) ??
        paths[0],
    };
  }, [files, sourceFile]);

  if (!project) return <p role="alert">项目为空或文件名无效，无法查看源码。</p>;
  return (
    <section className="artifact-live" aria-label="项目源码">
      <div className="artifact-hint">本地只读 · {project.paths.length} 个文件 · 不执行项目代码</div>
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
        <ReadOnlySource />
      </SandpackProvider>
    </section>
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
