import { createServer } from "vite";
import { beforeAll, expect, it } from "vitest";
import { staticPreview } from "../../apps/web/src/features/artifacts/staticPreview.ts";

let reactProject: (files: Record<string, string>) => Promise<string>;

beforeAll(async () => {
  // Exercise the Web app's actual plugin and trusted React runtime.
  const server = await createServer({
    root: "apps/web",
    server: { middlewareMode: true, hmr: false, watch: null },
    optimizeDeps: { noDiscovery: true },
    logLevel: "error",
  });
  try {
    const compiler = await server.ssrLoadModule("/src/features/projects/reactProject.ts");
    reactProject = compiler.reactProject;
  } finally {
    await server.close();
  }
});

it("assembles reachable TSX, React and CSS without running the project or parsing its markup", async () => {
  const html = await reactProject({
    "main.tsx": `import {createRoot} from "react-dom/client";
      import App from "./App";import "./style.css";
      createRoot(document.getElementById("root")!).render(<App/>);`,
    "App.tsx": `import {useState} from "react";
      throw new Error("must not execute");
      export default function App(){const [n]=useState<number>(1);return <div>{n}{"</script><img src=x>"}</div>}`,
    "style.css": "/* </style></script><meta http-equiv=refresh> */ .example{color:salmon}",
    "unused.js": "ignored-module",
  });
  expect(html).toContain('id="root"');
  expect(html).toContain("naviModules");
  expect(html).toContain("color:salmon");
  expect(html).not.toContain("ignored-module");
  expect(html.match(/<\/script>/gi)).toHaveLength(1);
  expect(html).not.toContain("<img");
  expect(staticPreview(html).html).not.toMatch(/<script|<img|http-equiv=refresh|salmon/);
});

it("resolves explicit JSX paths and cyclic same-level dependencies", async () => {
  const html = await reactProject({
    "main.jsx": 'import "./App.jsx";',
    "App.jsx": 'import "./main.jsx";export default ()=><span>cyclic-value</span>;',
  });
  expect(html.match(/cyclic-value/g)).toHaveLength(1);
});

it.each([
  'import "lodash";',
  'import "https://invalid.test/remote.js";',
  'import "../other.js";',
  'import "./missing";',
  'import("./App.jsx");',
  "require(location.hash);",
  "export const x = <span>;",
])("rejects unsupported or incomplete sources %s", async (main) => {
  await expect(reactProject({ "main.jsx": main })).rejects.toThrow();
});

it("requires one unambiguous entry", async () => {
  await expect(reactProject({})).rejects.toThrow(/入口/);
  await expect(reactProject({ "main.tsx": "", "main.jsx": "" })).rejects.toThrow(/入口/);
});

it("selects App among sibling components and resolves their static imports", async () => {
  const html = await reactProject({
    "Button.tsx": "export function Button(){ return <button>component-label</button> }",
    "App.tsx":
      "import {Button} from './Button'; export default function App() { return <Button/> }",
  });
  expect(html).toContain("component-label");
  expect(staticPreview(html).html).not.toContain("component-label");
});

it("rejects ambiguous component collections without executing a component", async () => {
  await expect(reactProject({ "One.tsx": "", "Two.jsx": "" })).rejects.toThrow(/入口/);
});
