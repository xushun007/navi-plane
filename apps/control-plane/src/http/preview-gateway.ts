import { randomBytes } from "node:crypto";
import { Agent } from "node:http";
import { Agent as SecureAgent } from "node:https";
import type { Duplex } from "node:stream";
import proxy from "@fastify/http-proxy";
import Fastify from "fastify";
import WebSocket, { createWebSocketStream } from "ws";

type Grant = {
  origin: string;
  valid: () => Promise<boolean>;
  connect: () => Duplex;
};
type Lease = Grant & { expiresAt: number; streams: Set<Duplex> };

export function agentStream(url: URL, headers: Record<string, string>) {
  const socket = new WebSocket(url, {
    headers,
    handshakeTimeout: 15000,
    perMessageDeflate: false,
    maxPayload: 131072,
  });
  const stream = createWebSocketStream(socket);
  let idle: NodeJS.Timeout | undefined;
  const reset = () => idle?.refresh();
  stream.once("close", () => clearTimeout(idle));
  // Node HTTP and ws both configure TCP options, but the carrier owns its socket.
  return Object.assign(stream, {
    ref: () => stream,
    unref: () => stream,
    setNoDelay: () => stream,
    setKeepAlive: () => stream,
    setTimeout(ms: number, callback?: () => void) {
      clearTimeout(idle);
      stream.off("data", reset);
      if (ms > 0) {
        if (callback) stream.once("timeout", callback);
        idle = setTimeout(() => stream.emit("timeout"), ms).unref();
        stream.on("data", reset);
      }
      return stream;
    },
  });
}

export function previewGateway(port = 4321) {
  const gateway = Fastify({ logger: false, forceCloseConnections: true });
  const grants = new Map<string, Lease>();
  function revoke(host: string) {
    const lease = grants.get(host);
    grants.delete(host);
    for (const stream of lease?.streams ?? []) stream.destroy();
  }
  async function active(host: string) {
    const lease = grants.get(host);
    if (!lease) return;
    if (lease.expiresAt <= Date.now() || !(await lease.valid().catch(() => false)))
      return revoke(host);
    return grants.get(host);
  }
  const timer = setInterval(() => {
    for (const host of grants.keys()) void active(host);
  }, 15000).unref();
  gateway.addHook("preClose", async () => {
    clearInterval(timer);
    for (const host of grants.keys()) revoke(host);
  });
  const agent = new Agent({ keepAlive: true, maxSockets: 12, maxTotalSockets: 128 });
  // Each random hostname creates a distinct HTTP connection pool. No DNS fallback.
  agent.createConnection = ({ hostname }) => {
    const lease = hostname && grants.get(hostname);
    if (!lease) throw Error("Preview expired");
    const stream = lease.connect();
    lease.streams.add(stream);
    stream.once("close", () => lease.streams.delete(stream));
    return stream;
  };
  gateway.setErrorHandler((_error, _request, reply) => reply.code(502).send());
  gateway.addHook("onRequest", async (req, reply) => {
    const host = req.hostname;
    const lease = await active(host);
    const origin = req.headers.origin;
    const dest = req.headers["sec-fetch-dest"];
    if (
      !lease ||
      req.host !== `${host}:${port}` ||
      (origin && origin !== `http://${req.host}`) ||
      (req.headers.upgrade && !origin) ||
      dest === "serviceworker" ||
      dest === "document" ||
      (req.headers["sec-fetch-site"] === "cross-site" && dest !== "iframe") ||
      !["GET", "HEAD"].includes(req.method) ||
      req.headers["transfer-encoding"] ||
      Number(req.headers["content-length"]) > 0
    )
      return reply.code(403).send();
    reply.headers({
      "cache-control": "no-store",
      "referrer-policy": "no-referrer",
      "x-content-type-options": "nosniff",
      "content-security-policy": `default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval' blob:; style-src 'self' 'unsafe-inline'; connect-src 'self' ws://${req.host}; img-src 'self' data: blob:; font-src 'self' data:; object-src 'none'; worker-src 'none'; base-uri 'none'; frame-src 'none'; frame-ancestors ${lease.origin}; form-action 'self'`,
    });
  });
  const wsClientOptions = {
    agent,
    origin: "http://localhost",
    handshakeTimeout: 20000,
    rewriteRequestHeaders: () => ({ host: "localhost" }),
  };
  gateway.register(proxy, {
    upstream: "",
    websocket: true,
    httpMethods: ["GET", "HEAD"],
    http: { agents: { "http:": agent, "https:": new SecureAgent() } },
    wsClientOptions,
    replyOptions: {
      getUpstream: (request) => `http://${request.hostname}`,
      rewriteRequestHeaders: (req) => ({
        host: "localhost",
        accept: req.headers.accept ?? "*/*",
        ...(req.headers.range ? { range: req.headers.range } : {}),
      }),
      rewriteHeaders: (headers) =>
        Object.fromEntries(
          Object.entries(headers).filter(([name]) =>
            [
              "content-type",
              "content-encoding",
              "content-range",
              "accept-ranges",
              "content-length",
            ].includes(name),
          ),
        ),
      timeout: 30000,
      retriesCount: 0,
      maxRetriesOn503: 0,
      onError: (reply) => reply.code(502).send(),
    },
  });
  function issue(grant: Grant) {
    const host = `${randomBytes(24).toString("hex")}.localhost`;
    const expiresAt = Date.now() + 1800000;
    const oldest = grants.keys().next().value;
    if (grants.size >= 128 && oldest) revoke(oldest);
    grants.set(host, { ...grant, expiresAt, streams: new Set() });
    return { url: `http://${host}:${port}/`, expiresAt };
  }
  return { gateway, issue };
}
