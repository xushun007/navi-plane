import { type DefaultTreeAdapterTypes, html, parse, serialize } from "parse5";

const tags = new Set(
  (
    "html head body style main section header footer nav article aside div span p br hr " +
    "a b i u s small strong em mark code pre kbd blockquote q cite time abbr sup sub " +
    "h1 h2 h3 h4 h5 h6 ul ol li dl dt dd figure figcaption img details summary " +
    "table caption colgroup col tbody thead tfoot tr td th progress meter button label"
  ).split(" "),
);
const attributes = new Set(
  "class id style title dir lang alt width height colspan rowspan scope value max min open".split(
    " ",
  ),
);
const policy =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'";

// Parse without a browser document so even the original, unfiltered markup can't fetch resources.
export function staticPreview(source: string) {
  const document = parse(source);
  let dynamic = false;
  let visible = false;
  function filter(parent: DefaultTreeAdapterTypes.ParentNode, depth: number) {
    if (depth > 128) throw new Error("Preview nesting limit");
    parent.childNodes = parent.childNodes.filter((node) => {
      if (node.nodeName === "#text" && "value" in node) {
        if (parent.nodeName !== "style" && node.value.trim()) visible = true;
        return true;
      }
      if (!("tagName" in node)) return false;
      if (node.tagName === "script" || node.tagName === "canvas") dynamic = true;
      if (node.namespaceURI !== html.NS.HTML || !tags.has(node.tagName)) return false;
      node.attrs = node.attrs.filter(
        ({ name, value }) =>
          attributes.has(name) ||
          (node.tagName === "img" &&
            name === "src" &&
            /^data:image\/(png|jpeg|gif|webp);base64,/i.test(value)),
      );
      if (node.tagName === "img" && node.attrs.some(({ name }) => name === "src")) visible = true;
      filter(node, depth + 1);
      return true;
    });
  }
  filter(document, 0);
  // The policy must precede every retained style or image.
  const prefix = `<!doctype html><meta http-equiv="Content-Security-Policy" content="${policy}"><meta name="referrer" content="no-referrer">`;
  return { html: prefix + serialize(document), dynamic, visible };
}
