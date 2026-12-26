import { type WorkspaceRequest, workspaceReply } from "@navi/protocol/internal";
import { workPath, workRead, workRestore } from "@navi/protocol/public";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  commitWorkspace,
  getWorkspace,
  workHistory,
  workspaceVersion,
} from "../infrastructure/postgres/workspace.ts";
import { headers, probe } from "../modules/scheduling/registry.ts";

import { sendDownload } from "./download.ts";

const base = "/v1/sessions/:id/workspace";
const params = z.object({ id: z.uuid() });

// The shared workspace volume is independent of model availability and execution capacity.
async function access(request: Exclude<WorkspaceRequest, { action: "edit" }>) {
  for (const node of await probe()) {
    if (!node) continue;
    try {
      const res = await fetch(`${node.endpoint}/workspace`, {
        method: "POST",
        headers,
        body: JSON.stringify(request),
        redirect: "error",
        signal: AbortSignal.timeout(10000),
      });
      if (!res.ok) {
        await res.body?.cancel();
        if ([400, 404, 410, 413].includes(res.status)) return res.status;
      } else {
        const result = workspaceReply.parse(await res.json());
        if (result.action === request.action) return result;
      }
    } catch {
      // Never relay internal paths or server error details to the client.
    }
  }
  return 503;
}

export function registerWorkspace(app: FastifyInstance) {
  app.get(base, async (req, reply) => {
    const state = await getWorkspace(req.principal, params.parse(req.params).id);
    if (!state) return reply.code(404).send();
    const result = await access({ ...state.ref, action: "list" });
    if (typeof result === "number") return reply.code(result).send();
    if (result.action !== "list") return reply.code(503).send();
    return {
      version: workspaceVersion(state.ref),
      running: state.running,
      entries: result.entries,
    };
  });

  const changes = `${base}/changes/:runId`;
  const selection = params.extend({ runId: z.uuid() });
  app.get(changes, async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    const { id, runId } = selection.parse(req.params);
    const { path } = z.strictObject({ path: workPath.optional() }).parse(req.query);
    const history = await workHistory(req.principal, id, runId);
    if (!history) return reply.code(404).send();
    const result = await access({ action: "compare", ...history.before, end: history.end, path });
    if (typeof result === "number") return reply.code(result).send();
    if (result.action !== "compare") return reply.code(503).send();
    if (path) return result.result;
    const state = await getWorkspace(req.principal, id);
    if (!state) return reply.code(404).send();
    return { changes: result.result, version: workspaceVersion(state.ref), running: state.running };
  });
  app.post(`${changes}/restore`, async (req, reply) => {
    const { id, runId } = selection.parse(req.params);
    const { version, point } = workRestore.parse(req.body);
    const state = await getWorkspace(req.principal, id);
    if (!state) return reply.code(404).send();
    if (state.running) return reply.code(409).send({ code: "SESSION_BUSY" });
    if (workspaceVersion(state.ref) !== version)
      return reply.code(409).send({ code: "STALE_VERSION" });
    const history = await workHistory(req.principal, id, runId);
    if (!history) return reply.code(404).send();
    const result = await access({
      ...history.before,
      action: "restore",
      ...(point === "after" ? { workCheckpoint: history.end } : {}),
    });
    if (typeof result === "number") return reply.code(result).send();
    if (result.action !== "restore") return reply.code(503).send();
    const conflict = await commitWorkspace(req.principal, state.ref, result.checkpoint);
    if (conflict) return reply.code(409).send({ code: conflict });
    return { version: workspaceVersion({ ...state.ref, workCheckpoint: result.checkpoint }) };
  });

  app.put(`${base}/file`, (_req, reply) => reply.code(403).send({ code: "READ_ONLY" }));
  app.get(`${base}/file`, async (req, reply) => {
    const file = workRead.parse(req.query);
    const state = await getWorkspace(req.principal, params.parse(req.params).id);
    if (!state) return reply.code(404).send();
    if (workspaceVersion(state.ref) !== file.version)
      return reply.code(409).send({ code: "STALE_VERSION" });
    const result = await access({ ...state.ref, path: file.path, action: "read" });
    if (typeof result === "number") return reply.code(result).send();
    if (result.action !== "read") return reply.code(503).send();
    return sendDownload(
      reply,
      file.path.slice(file.path.lastIndexOf("/") + 1),
      Buffer.from(result.data, "base64"),
    );
  });
}
