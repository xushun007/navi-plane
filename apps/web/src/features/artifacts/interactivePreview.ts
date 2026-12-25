// A sandboxed document can still navigate itself. Keep it inside a second,
// trusted document whose frame-src policy also governs those navigations.
// about:srcdoc inherits CSP, but doesn't require fetching a frame URL.
const policy = [
  "default-src 'none'",
  "frame-src 'none'",
  "connect-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  "img-src data:",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

export function interactivePreview(source: string) {
  // Keep the trusted wrapper independent of the app URL, including its session hash.
  const escaped = source
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
  return `<!doctype html>
    <base href="about:blank">
    <meta http-equiv="Content-Security-Policy" content="${policy}">
    <meta name="referrer" content="no-referrer">
    <meta http-equiv="x-dns-prefetch-control" content="off">
    <style>html,body,iframe{width:100%;height:100%;margin:0;border:0;display:block}</style>
    <iframe title="HTML 交互内容" sandbox="allow-scripts" referrerpolicy="no-referrer" srcdoc="${escaped}"></iframe>`;
}
