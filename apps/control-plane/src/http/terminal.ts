import { on } from "node:events";
import { terminalEvent } from "@navi/protocol/internal";
import {
  type Identity,
  sandboxAction,
  type TerminalServer,
  terminalClient,
} from "@navi/protocol/public";
import type { FastifyInstance } from "fastify";
import WebSocket from "ws";
import { z } from "zod";
import { candidatesFor, headers } from "../modules/scheduling/registry.ts";
import {
  abandonSandbox,
  deferInspection,
  reserveTerminal,
  type TerminalClaim,
  updateTerminal,
} from "../storage.ts";

import { streamAccess } from "./stream-access.ts";

const params = z.object({ id: z.uuid() });
const query = z.strictObject({ expected: sandboxAction.shape.id.optional() });
const bufferLimit = 1024 * 1024;

function send(client: WebSocket, event: TerminalServer) {
  if (client.readyState === WebSocket.OPEN) client.send(JSON.stringify(event));
}
function fail(client: WebSocket, code: string) {
  send(client, { type: "error", code });
  client.close();
}

async function relay(client: WebSocket, claim: TerminalClaim, endpoint: string, actor: Identity) {
  const url = new URL("/terminal", endpoint);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  const agent = new WebSocket(url, {
    headers: { Authorization: headers.Authorization },
    maxPayload: 300_000,
    handshakeTimeout: 5000,
    perMessageDeflate: false,
  });
  let finalizing: NodeJS.Timeout | undefined;
  let started = false;
  let ready = false;
  let closing = false;
  let clientAlive = true;
  let agentAlive = true;
  let renewedAt = performance.now();
  const stop = (code: string) => {
    fail(client, code);
    agent.terminate();
  };
  function detach() {
    if (closing) return;
    closing = true;
    if (!started) return agent.terminate();
    finalizing = setTimeout(() => stop("TERMINAL_DISCONNECTED"), 120000).unref();
    // Keep the upstream alive until the final checkpoint has been committed.
    if (agent.readyState === WebSocket.OPEN) agent.send(JSON.stringify({ type: "close" }));
  }
  const access = streamAccess(actor, () => {
    detach();
    client.close(1008, "Access revoked");
  });
  client.once("close", detach);
  client.on("pong", () => {
    clientAlive = true;
  });
  agent.on("pong", () => {
    agentAlive = true;
  });
  agent.once("open", async () => {
    if (!access.check() || closing || client.readyState !== WebSocket.OPEN)
      return agent.terminate();
    const now = performance.now();
    const ok = await updateTerminal(claim, { type: "start" }).catch(() => false);
    if (agent.readyState !== WebSocket.OPEN) return;
    if (!ok || performance.now() - now > 10000) return stop("LEASE_LOST");
    if (!access.check() || closing || client.readyState !== WebSocket.OPEN)
      return agent.terminate();
    renewedAt = now;
    started = true;
    agent.send(JSON.stringify({ ...claim.request, sessionId: claim.workspaceKey }));
  });
  client.on("message", (raw, binary) => {
    if (!access.check() || closing || client.readyState !== WebSocket.OPEN) return;
    if (performance.now() - renewedAt > 40000) return stop("LEASE_LOST");
    try {
      if (binary || !Buffer.isBuffer(raw)) return fail(client, "TERMINAL_PROTOCOL");
      const frame = terminalClient.parse(JSON.parse(raw.toString()));
      if (frame.type === "close") return detach();
      if (!ready || agent.readyState !== WebSocket.OPEN) return fail(client, "TERMINAL_PROTOCOL");
      if (agent.bufferedAmount > bufferLimit) return fail(client, "TERMINAL_OVERFLOW");
      agent.send(JSON.stringify(frame));
    } catch {
      fail(client, "TERMINAL_PROTOCOL");
    }
  });

  // An agent ping is proof of a *renewed* DB lease. On network loss the
  // agent stops its PTY before another writer can acquire the session.
  const heartbeat = setInterval(async () => {
    if (!access.check()) return;
    if (!clientAlive) client.terminate();
    if (!started) return;
    if (!agentAlive) return stop("TERMINAL_DISCONNECTED");
    if (client.readyState === WebSocket.OPEN) {
      clientAlive = false;
      client.ping();
    }
    const now = performance.now();
    if (now - renewedAt > 35000) return stop("LEASE_LOST");
    const ok = await updateTerminal(claim, { type: "renew" }).catch(() => false);
    if (agent.readyState !== WebSocket.OPEN) return;
    if (!ok || performance.now() - now > 10000) return stop("LEASE_LOST");
    if (!access.check()) return;
    renewedAt = now;
    agentAlive = false;
    agent.ping();
  }, 20000);
  try {
    // Bound pending frames while a checkpoint is committing, preserving order.
    for await (const [raw, binary] of on(agent, "message", {
      close: ["close"],
      highWaterMark: 16,
      lowWaterMark: 4,
    })) {
      if (binary || !Buffer.isBuffer(raw)) return stop("TERMINAL_PROTOCOL");
      const frame = terminalEvent.parse(JSON.parse(raw.toString()));
      if (frame.type === "error" && frame.code === "TERMINAL_STOP_UNKNOWN") return stop(frame.code);
      if (frame.type === "saved") return stop("TERMINAL_PROTOCOL");
      if (frame.type === "checkpoint" || frame.type === "closed") {
        if (!(await updateTerminal(claim, frame))) return stop("LEASE_LOST");
        if (frame.type === "closed") {
          closing = true;
          send(client, frame);
          client.close();
          return;
        }
        if (access.check()) send(client, { type: "saved" });
        continue;
      }
      if (!access.check()) continue;
      if (frame.type === "ready") ready = true;
      if (client.bufferedAmount > bufferLimit) {
        fail(client, "TERMINAL_OVERFLOW");
        detach();
      }
      send(client, frame);
    }
    fail(client, "TERMINAL_DISCONNECTED");
  } finally {
    access.dispose();
    clearTimeout(finalizing);
    clearInterval(heartbeat);
    client.off("close", detach);
    agent.close();
    // After start only confirmed closure or guest release can clear the writer.
    if (started) await deferInspection(claim.request.sessionId, claim.token);
    else await abandonSandbox(claim.request.sessionId, claim.token);
  }
}

export function registerTerminal(app: FastifyInstance) {
  app.get(
    "/v1/sessions/:id/terminal",
    {
      websocket: true,
      async preValidation(req, reply) {
        if (req.headers.origin !== `${req.protocol}://${req.host}`) return reply.code(403).send();
        params.parse(req.params);
        query.parse(req.query);
      },
    },
    async (client, req) => {
      try {
        const { id } = params.parse(req.params);
        const claim = await reserveTerminal(req.principal, id, query.parse(req.query).expected);
        if (typeof claim === "number")
          return fail(client, claim === 409 ? "SESSION_BUSY" : "TERMINAL_UNAVAILABLE");
        const [node] = await candidatesFor(claim.request.target, claim.request.sandboxScope);
        if (!node || client.readyState !== WebSocket.OPEN) {
          await abandonSandbox(id, claim.token);
          return fail(client, "TERMINAL_UNAVAILABLE");
        }
        await relay(client, claim, node.endpoint, req.principal);
      } catch {
        fail(client, "TERMINAL_DISCONNECTED");
      }
    },
  );
}
