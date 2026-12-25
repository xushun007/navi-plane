import { fileName } from "@navi/protocol/public";
import { type DefaultTreeAdapterTypes, defaultTreeAdapter, html, parse, serialize } from "parse5";

type Element = DefaultTreeAdapterTypes.Element;
const resource = new Set([
  "src",
  "href",
  "srcset",
  "imagesrcset",
  "poster",
  "ping",
  "action",
  "formaction",
  "background",
  "srcdoc",
]);
const external = "项目预览只支持同目录的 CSS 和 JavaScript 文件，不支持外部资源。";

function attribute(node: Element, name: string) {
  return node.attrs.find((a) => a.name === name)?.value;
}

function checkStyle(css: string) {
  // Reject CSS subrequests, including escaped identifiers. The enclosing preview's
  // CSP remains the enforcement boundary for dynamically generated content.
  const normalized = css
    .replace(/\/\*[\s\S]*?(?:\*\/|$)/g, "")
    .replace(/\\([a-f0-9]{1,6})\s?|\\(.)/gi, (_, hex: string | undefined, letter: string) =>
      hex ? String.fromCodePoint(Math.min(0x10ffff, Number.parseInt(hex, 16))) : letter,
    );
  if (/@import\b|(?:url|image-set)\s*\(/i.test(normalized)) throw new Error(external);
}

function checkResources(node: Element) {
  if (
    node.tagName === "base" ||
    (node.tagName === "meta" && attribute(node, "http-equiv")?.trim().toLowerCase() === "refresh")
  )
    throw new Error(external);
  for (const { name, value } of node.attrs) {
    if (name === "style") checkStyle(value);
    if (name === "href" && value.startsWith("#")) continue;
    if (
      node.tagName === "img" &&
      name === "src" &&
      /^data:image\/(png|jpeg|gif|webp);base64,/i.test(value)
    )
      continue;
    if (resource.has(name) || (node.tagName === "object" && name === "data"))
      throw new Error(external);
  }
}

// This assembles source only. Always use staticPreview or the sandboxed
// interactivePreview for display, never inject the result into the application.
export function projectSource(entry: string, files: Record<string, string>): string {
  return assemble(entry, (name) => {
    if (!Object.hasOwn(files, name) || typeof files[name] !== "string")
      throw new Error(`项目缺少文件：${name}`);
    return files[name];
  });
}

// Discover dependencies through the same parser and resource checks used for assembly.
// Only return a document after all referenced sources have passed those checks.
export async function loadPage(source: string, load: (name: string) => Promise<string>) {
  const names = new Set<string>();
  const entry = "index.html";
  const document = assemble(entry, (name) => {
    if (name === entry) return source;
    names.add(name);
    return "";
  });
  if (!names.size) return document;
  const files: Record<string, string> = { [entry]: source };
  for (const name of names) files[name] = await load(name);
  return projectSource(entry, files);
}

function assemble(entry: string, resolve: (name: string) => string) {
  function read(path: string, suffix: RegExp) {
    const name = path.trim().replace(/^\.\//, "");
    if (!fileName.safeParse(name).success || /[:?#%]/.test(name) || !suffix.test(name))
      throw new Error(external);
    return resolve(name);
  }
  const source = read(entry, /\.html?$/i);
  // Count expanded references, not only unique files, before serialization.
  let remaining = 2 * 1024 * 1024 - source.length;
  if (remaining < 0) throw new Error("项目预览内容过大");
  const document = parse(source);
  const deferred: Element[] = [];
  let body: Element | undefined;

  function inline(node: Element, script: boolean, path: string) {
    const code = read(path, script ? /\.m?js$/i : /\.css$/i);
    remaining -= code.length;
    if (remaining < 0) throw new Error("项目预览内容过大");
    node.attrs = node.attrs.filter(
      ({ name }) => name !== "src" && name !== "href" && name !== "rel",
    );
    node.tagName = node.nodeName = script ? "script" : "style";
    node.childNodes = [];
    // parse5 serializes raw-text elements verbatim. Escape end tags without
    // changing their value inside JS/CSS strings.
    const text = script
      ? code.replace(/<(?=\/script|!--)/gi, "\\x3C")
      : code.replace(/<(?=\/style)/gi, "\\3C ");
    defaultTreeAdapter.insertText(node, text);
  }
  function visit(parent: DefaultTreeAdapterTypes.ParentNode, depth: number, inTemplate = false) {
    if (depth > 128) throw new Error("项目预览嵌套层级过深");
    parent.childNodes = parent.childNodes.filter((node) => {
      if (!("tagName" in node)) return true;
      const script = node.tagName === "script";
      const src = attribute(node, "src");
      const href = attribute(node, "href");
      if (node.namespaceURI === html.NS.HTML) {
        if (node.tagName === "body" && !inTemplate) body = node;
        if (script && src !== undefined) inline(node, true, src);
        else if (
          node.tagName === "link" &&
          href !== undefined &&
          attribute(node, "rel")?.toLowerCase().split(/\s+/).includes("stylesheet")
        )
          inline(node, false, href);
      }
      checkResources(node);
      if (node.tagName === "style")
        for (const child of node.childNodes) if ("value" in child) checkStyle(child.value);
      if ("content" in node) visit(node.content, depth + 1, true);
      visit(node, depth + 1, inTemplate);
      // Classic inline scripts ignore defer. Move those scripts after the page markup.
      if (
        script &&
        src !== undefined &&
        !inTemplate &&
        attribute(node, "defer") !== undefined &&
        attribute(node, "type")?.toLowerCase() !== "module"
      ) {
        deferred.push(node);
        return false;
      }
      return true;
    });
  }
  visit(document, 0);
  if (deferred.length && !body) throw new Error("无法加载延迟脚本");
  if (body) for (const script of deferred) defaultTreeAdapter.appendChild(body, script);
  return serialize(document);
}
