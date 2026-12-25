import runtime from "virtual:navi-react-runtime?raw";
import { fileName } from "@navi/protocol/public";
import { parse } from "acorn";
import { simple } from "acorn-walk";
import { transform } from "sucrase";
import { reactEntries } from "./projectEntry";

const shared = new Set(["react", "react-dom", "react-dom/client", "react/jsx-runtime"]);
const extensions = [".tsx", ".jsx", ".ts", ".js"];

function compile(file: string, source: string) {
  if (file.endsWith(".css"))
    return {
      code: `const style=document.createElement("style");style.textContent=${JSON.stringify(source)};document.head.append(style);`,
      imports: [],
    };
  const imports = new Set<string>();
  let code: string;
  try {
    code = transform(source, {
      transforms: file.endsWith(".ts")
        ? ["typescript", "imports"]
        : ["jsx", "typescript", "imports"],
      jsxRuntime: "automatic",
      production: true,
      keepUnusedImports: true,
      preserveDynamicImport: true,
    }).code;
    const tree = parse(code, { ecmaVersion: "latest", sourceType: "script" });
    simple(tree, {
      ImportExpression() {
        throw new Error("dynamic");
      },
      CallExpression({ callee, arguments: args }) {
        if (callee.type !== "Identifier" || callee.name !== "require") return;
        if (args.length !== 1 || args[0].type !== "Literal" || typeof args[0].value !== "string")
          throw new Error("dynamic");
        imports.add(args[0].value);
      },
    });
  } catch {
    throw new Error(`${file} 无法编译，请检查语法并使用静态导入。`);
  }
  return { code, imports };
}

export async function reactProject(
  files: Record<string, string>,
  dependencies?: { has: (name: string) => boolean; load: (name: string) => Promise<string> },
): Promise<string> {
  const entries = reactEntries(Object.keys(files));
  if (entries.length !== 1)
    throw new Error("无法确定 React 入口。请提供唯一的 main.tsx、main.jsx 或 App 组件。");
  const [entry] = entries;
  const modules = new Map<string, string>();
  let selfMounting = false;
  const aliases = new Map<string, string>();

  async function add(file: string) {
    if (modules.has(file)) return;
    const source =
      dependencies && !Object.hasOwn(files, file) ? await dependencies.load(file) : files[file];
    const { code, imports } = compile(file, source);
    modules.set(file, code);
    if (file === entry && Array.from(imports).includes("react-dom/client")) selfMounting = true;
    for (const spec of imports) {
      if (shared.has(spec)) continue;
      const name = spec.slice(2);
      if (!spec.startsWith("./") || !fileName.safeParse(name).success)
        throw new Error(`${file} 引用了不支持的模块。仅支持 React、React DOM 和同层项目文件。`);
      const candidates = [name, ...extensions.map((ext) => name + ext)];
      const path = candidates.find(
        (path) =>
          (Object.hasOwn(files, path) || dependencies?.has(path)) &&
          /\.(?:[jt]sx?|css)$/.test(path),
      );
      if (!path) throw new Error(`${file} 缺少可用的本地模块 ${name}。`);
      aliases.set(spec, path);
      await add(path);
    }
  }
  await add(entry);
  const factories = Array.from(
    modules,
    ([name, code]) => `[${JSON.stringify(name)},function(module,exports,require){\n${code}\n}]`,
  );
  const program = `${runtime}
    const aliases=new Map(${JSON.stringify([...aliases])});
    const factories=new Map([${factories.join(",")}]);
    const cache=new Map();
    function load(name){
      if(cache.has(name)) return cache.get(name).exports;
      const module={exports:{}};
      cache.set(name,module);
      factories.get(name)(module,module.exports,spec=>{
        if(naviModules.has(spec)) return naviModules.get(spec);
        if(!aliases.has(spec)) throw new Error("Unsupported import");
        return load(aliases.get(spec));
      });
      return module.exports;
    }
    const entry = load(${JSON.stringify(entry)});
    if (!${selfMounting}) {
      const named = Object.keys(entry).filter(key => /^[A-Z]/.test(key) && typeof entry[key] === "function");
      const Component = entry.default ?? (named.length === 1 ? entry[named[0]] : undefined);
      const root = document.getElementById("root");
      if (Component) {
        naviModules.get("react-dom/client").createRoot(root).render(naviModules.get("react").createElement(Component));
      } else {
        root.textContent = "请默认导出一个 React 组件，或仅导出一个以大写字母开头的组件。";
      }
    }`;
  // Keep every '<' out of the inline string literal. Script and style text is
  // installed via textContent only inside the explicitly approved sandbox.
  const literal = JSON.stringify(program).replaceAll("<", "\\u003c");
  return `<!doctype html><html><head><meta charset="UTF-8"></head><body><div id="root"></div><script>
    window.addEventListener("error",()=>{document.getElementById("root").textContent="项目运行失败，请检查入口和源码。";});
    const script=document.createElement("script");
    script.textContent=${literal};
    document.body.append(script);
  </script></body></html>`;
}
