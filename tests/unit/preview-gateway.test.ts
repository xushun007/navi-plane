import { once } from "node:events";
import { createServer, request } from "node:http";
import { type AddressInfo, connect } from "node:net";
import { expect, it } from "vitest";
import WebSocket, { createWebSocketStream, WebSocketServer } from "ws";
import { agentStream, previewGateway } from "../../apps/control-plane/src/http/preview-gateway.ts";

it("isolates live HTTP and Vite upgrades over a private command stream", async () => {
  let redirect: string | undefined;
  const app = createServer((req, res) => {
    res.setHeader("set-cookie", "unsafe=test");
    res.setHeader("content-type", "application/json");
    if (redirect) return res.writeHead(303, { location: redirect, "content-length": 2 }).end("{}");
    res.end(JSON.stringify({ headers: req.headers, path: req.url }));
  });
  const hmr = new WebSocketServer({ server: app });
  hmr.on("connection", (ws, req) =>
    ws.on("message", () => ws.send(JSON.stringify({ path: req.url, headers: req.headers }))),
  );
  app.listen(0, "127.0.0.1");
  await once(app, "listening");
  const carrier = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await once(carrier, "listening");
  carrier.on("connection", (ws) => {
    const socket = connect((app.address() as AddressInfo).port, "127.0.0.1");
    const stream = createWebSocketStream(ws);
    stream.on("error", () => socket.destroy());
    stream.on("close", () => socket.destroy());
    socket.pipe(stream).pipe(socket);
  });
  const { gateway, issue } = previewGateway();
  await gateway.listen({ host: "127.0.0.1", port: 0 });
  const port = (gateway.server.address() as AddressInfo).port;
  let valid = true;
  const grant = issue({
    appPort: 5173,
    origin: "http://127.0.0.1:4173",
    valid: async () => valid,
    connect: () =>
      agentStream(new URL(`ws://127.0.0.1:${(carrier.address() as AddressInfo).port}`), {
        Authorization: "private",
      }),
  });
  const host = new URL(grant.url).host;
  const headers = { host, cookie: "browser-secret", authorization: "browser-secret" };
  const get = async (extra = {}) => {
    const req = request({
      hostname: "127.0.0.1",
      port,
      headers: { ...headers, ...extra },
      path: "/app.js?x=42",
    });
    req.end();
    const [res] = await once(req, "response");
    let body = "";
    for await (const chunk of res) body += chunk;
    return { body, status: res.statusCode, headers: res.headers };
  };
  try {
    expect((await get({ host: "localhost:4321" })).status).toBe(403);
    expect((await get({ origin: "http://other.localhost:4321" })).status).toBe(403);
    expect((await get({ "sec-fetch-dest": "serviceworker" })).status).toBe(403);
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.headers["set-cookie"]).toBeUndefined();
    expect(res.headers["content-security-policy"]).toContain(
      "frame-ancestors http://127.0.0.1:4173",
    );
    expect(JSON.parse(res.body).path).toBe("/app.js?x=42");
    expect(res.body).not.toMatch(/secret|private|authorization|cookie/);
    for (const [location, path] of [
      ["?tab=a#items", "/app.js?tab=a#items"],
      ["http://localhost/app/", "/app/"],
      ["http://127.0.0.1:5173/page", "/page"],
      [`http://${host}/same`, "/same"],
      ["/safe/..//other.invalid/x", "//other.invalid/x"],
    ] as const) {
      redirect = location;
      const redirected = await get();
      expect(redirected.status).toBe(303);
      expect(redirected.headers.location).toBe(`http://${host}${path}`);
      expect(redirected.headers["set-cookie"]).toBeUndefined();
    }
    const other = issue({
      origin: "http://127.0.0.1:4173",
      appPort: 5173,
      valid: async () => true,
      connect: () => {
        throw Error("Must not contact another app");
      },
    });
    for (redirect of [
      other.url,
      "//other.invalid",
      "https://example.invalid/",
      "http://localhost:4311/",
      "http://localhost:49983/",
      "http://127.0.0.1:4321/",
      "http://user@localhost:5173/",
      "javascript:void(0)",
      "http://[",
    ]) {
      const blocked = await get();
      expect(blocked.status).toBe(502);
      expect(blocked.headers.location).toBeUndefined();
      expect(blocked.body).toBe("预览已阻止无效或跨应用的跳转。");
    }
    redirect = undefined;
    const ws = new WebSocket(`ws://127.0.0.1:${port}/?token=hmr`, "vite-hmr", {
      headers,
      origin: `http://${host}`,
    });
    await once(ws, "open");
    ws.send("test");
    const [data] = await once(ws, "message");
    expect(JSON.parse(data).path).toBe("/?token=hmr");
    expect(String(data)).not.toMatch(/secret|private|authorization|cookie/);
    const closed = once(ws, "close");
    valid = false;
    expect((await get()).status).toBe(403);
    await closed;
  } finally {
    await gateway.close();
    carrier.close();
    hmr.close();
    app.closeAllConnections();
    app.close();
  }
});
