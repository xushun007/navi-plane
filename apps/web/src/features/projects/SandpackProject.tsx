import {
  FileTabs,
  SandpackProvider,
  useActiveCode,
  useSandpack,
} from "@codesandbox/sandpack-react";
import { fileName } from "@navi/protocol/public";
import { useLayoutEffect, useState } from "react";
import { HighlightedCode } from "../../shared/code/HighlightedCode";
import "../artifacts/panel.css";

type SourceProps = {
  onActive: (name: string) => void;
};

export function SandpackProject({
  files,
  sourceFile,
  ...props
}: SourceProps & {
  files: Record<string, string>;
  sourceFile?: string;
}) {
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

function Source({ onActive }: SourceProps) {
  const { sandpack } = useSandpack();
  const { code } = useActiveCode();
  const name = sandpack.activeFile.slice("/project/".length);
  useLayoutEffect(() => {
    onActive(name);
  }, [name, onActive]);
  return (
    <>
      <FileTabs />
      <pre role="tabpanel">
        <HighlightedCode source={code} name={name} />
      </pre>
    </>
  );
}
