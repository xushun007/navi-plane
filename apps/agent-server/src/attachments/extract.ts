import { extension, extractedTextLimit, type Upload } from "@navi/protocol/public";
import { XMLParser } from "fast-xml-parser";
import { extractText, getDocumentProxy } from "unpdf";
import { LimitError, officeFiles } from "./office-zip.ts";

export type DocumentPart = {
  name: string;
  text: string;
  image?: { type: "base64"; media_type: "image/png" | "image/jpeg" | "image/webp"; data: string };
};
export { LimitError };

const decoder = new TextDecoder("utf-8", { fatal: true });
const xml = new XMLParser({
  preserveOrder: true,
  ignoreAttributes: false,
  removeNSPrefix: true,
  trimValues: false,
  parseTagValue: false,
  maxNestedTags: 80,
});
type Node = Record<string, unknown>;
function nodes(value: unknown): Node[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is Node => typeof item === "object" && item !== null);
}
function parse(bytes: Uint8Array) {
  const text = decoder.decode(bytes);
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw new Error("Unsupported markup");
  return nodes(xml.parse(text));
}
function contents(tree: Node[], tag: string): Node[][] {
  const found: Node[][] = [];
  for (const entry of tree)
    for (const [key, value] of Object.entries(entry)) {
      if (key === tag) found.push(nodes(value));
      else if (Array.isArray(value))
        for (const child of contents(nodes(value), tag)) found.push(child);
    }
  return found;
}
function textOf(tree: Node[]): string {
  return tree
    .map((node) =>
      Object.entries(node)
        .map(([key, value]) => {
          if (key === "#text") return String(value);
          if (key === "br") return "\n";
          if (key === "tab") return "\t";
          return textOf(nodes(value));
        })
        .join(""),
    )
    .join("");
}
function sheet(tree: Node[], strings: string[]) {
  return contents(tree, "row")
    .map((row) => {
      const fields: string[] = [];
      for (const cell of row) {
        if (!cell.c) continue;
        const attrs = nodes([cell[":@"]])[0];
        const letters = String(attrs?.["@_r"] ?? "").match(/^[A-Z]+/)?.[0];
        const index = letters
          ? Array.from(letters).reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1
          : fields.length;
        if (index > 1024) throw new LimitError();
        const value = contents(nodes(cell.c), "v")[0];
        const raw = value ? textOf(value) : contents(nodes(cell.c), "t").map(textOf).join("");
        fields[index] = attrs?.["@_t"] === "s" ? (strings[Number(raw)] ?? "") : raw;
      }
      return fields.join("\t");
    })
    .join("\n");
}
async function office(buffer: Buffer, ext: string) {
  const pattern =
    ext === "docx"
      ? /^word\/document\.xml$/
      : ext === "pptx"
        ? /^ppt\/slides\/slide\d+\.xml$/
        : /^xl\/(sharedStrings|worksheets\/sheet\d+)\.xml$/;
  const zip = await officeFiles(buffer, pattern);
  const shared = zip.get("xl/sharedStrings.xml");
  const strings = shared ? contents(parse(shared), "si").map(textOf) : [];
  const parts = Array.from(zip.entries())
    .filter(([n]) => n !== "xl/sharedStrings.xml")
    .sort(([a], [b]) => a.localeCompare(b, "en", { numeric: true }));
  return parts
    .map(([, data], i) => {
      const tree = parse(data);
      if (ext === "xlsx") return `工作表 ${i + 1}\n${sheet(tree, strings)}`;
      const body = contents(tree, "p")
        .map((p) => contents(p, "t").map(textOf).join(""))
        .join("\n");
      return ext === "pptx" ? `幻灯片 ${i + 1}\n${body}` : body;
    })
    .join("\n\n");
}

export async function extract(file: Upload): Promise<DocumentPart> {
  const { name, data } = file;
  const ext = extension(name);
  const bytes = Buffer.from(data, "base64");
  if (["jpg", "jpeg", "png", "webp"].includes(ext)) {
    const mime = ext === "png" ? "image/png" : ext === "webp" ? "image/webp" : "image/jpeg";
    const valid =
      mime === "image/png"
        ? bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a"
        : mime === "image/jpeg"
          ? bytes.subarray(0, 3).toString("hex") === "ffd8ff"
          : bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP";
    if (!valid) throw new Error("Invalid image");
    return { name, text: "", image: { type: "base64", media_type: mime, data } };
  }
  let text: string;
  if (ext === "pdf") {
    const pdf = await getDocumentProxy(new Uint8Array(bytes));
    try {
      if (pdf.numPages > 100) throw new LimitError();
      text = (await extractText(pdf, { mergePages: true })).text;
    } finally {
      await pdf.loadingTask.destroy();
    }
  } else if (["docx", "pptx", "xlsx"].includes(ext)) text = await office(bytes, ext);
  else text = decoder.decode(bytes);
  if (!text.trim() || text.includes("\0")) throw new Error("No readable text");
  if (text.length > extractedTextLimit) throw new LimitError();
  return { name, text };
}
