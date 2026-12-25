import { SandpackCodeEditor, SandpackProvider, useActiveCode } from "@codesandbox/sandpack-react";
import { useLayoutEffect, useState } from "react";

type Props = { draft: string; readOnly: boolean; change: (value: string) => void };
function Editor({ readOnly, change }: Pick<Props, "readOnly" | "change">) {
  const { code } = useActiveCode();
  useLayoutEffect(() => change(code), [code, change]);
  return (
    <SandpackCodeEditor
      readOnly={readOnly}
      showLineNumbers
      wrapContent
      showTabs={false}
      showRunButton={false}
      initMode="immediate"
    />
  );
}

export default function SandpackEditor({ draft, ...props }: Props) {
  // Seed once per editing session. Replacing files on each keystroke resets editor history.
  const [files] = useState(() => ({ "/index.html": draft }));
  return (
    <SandpackProvider
      template="static"
      files={files}
      options={{
        autorun: false,
        externalResources: [],
        activeFile: "/index.html",
        initMode: "immediate",
      }}
    >
      <Editor {...props} />
    </SandpackProvider>
  );
}
