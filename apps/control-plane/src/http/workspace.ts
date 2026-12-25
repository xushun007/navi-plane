import { type WorkspaceRequest, workspaceReply } from "@navi/protocol/internal";
import { workEdit, workRead } from "@navi/protocol/public";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { workspaceVersion } from "../domain/workspace.ts";
import { headers, probe } from "../modules/scheduling/registry.ts";
import { commitWorkspace, getWorkspace } from "../storage.ts";

import { sendDownload } from "./download.ts";

const base = "/v1/sessions/:id/workspace";
const params = z.object({ id: z.uuid() });

// The shared workspace volume is independent of model availability and execution capacity.
async function access(request: WorkspaceRequest) {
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
        if ([400, 404, 413].includes(res.status)) return res.status;
      } else {
        const result = workspaceReply.parse(await res.json());
        if (result.action === request.action) return result;
      }
    } catch {
      // Never relay internal paths or server error details to the client.
    }
    if (request.action === "edit") break;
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

  app.route({
    method: ["GET", "PUT"],
    url: `${base}/file`,
    async handler(req, reply) {
      const file =
        req.method === "PUT"
          ? workEdit.parse(req.body)
          : { ...workRead.parse(req.query), content: undefined };
      const state = await getWorkspace(req.principal, params.parse(req.params).id);
      if (!state) return reply.code(404).send();
      if (workspaceVersion(state.ref) !== file.version)
        return reply.code(409).send({ code: "STALE_VERSION" });
      const ref = { ...state.ref, path: file.path };
      if (file.content === undefined) {
        const result = await access({ ...ref, action: "read" });
        if (typeof result === "number") return reply.code(result).send();
        if (result.action !== "read") return reply.code(503).send();
        return sendDownload(
          reply,
          file.path.slice(file.path.lastIndexOf("/") + 1),
          Buffer.from(result.data, "base64"),
        );
      }
      if (state.running) return reply.code(409).send({ code: "SESSION_BUSY" });
      const result = await access({ ...ref, action: "edit", content: file.content });
      if (typeof result === "number") return reply.code(result).send();
      if (result.action !== "edit") return reply.code(503).send();
      const error = await commitWorkspace(req.principal, state.ref, result.checkpoint);
      if (error) return reply.code(409).send({ code: error });
      const version = workspaceVersion({ ...state.ref, workCheckpoint: result.checkpoint });
      return { version, running: false, entries: result.entries };
    },
  });
}
