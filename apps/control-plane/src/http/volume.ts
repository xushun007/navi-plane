import { createHash } from "node:crypto";
import { volumeReply } from "@navi/protocol/internal";
import { workRead } from "@navi/protocol/public";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { candidatesFor, headers } from "../modules/scheduling/registry.ts";
import { readSandbox } from "../storage.ts";
import { sendDownload } from "./download.ts";

export function registerVolume(app: FastifyInstance) {
  app.get("/v1/sessions/:id/workspace/volume", async (req, reply) => {
    reply.header("Cache-Control", "private, no-store");
    const { id: sessionId } = z.object({ id: z.uuid() }).parse(req.params);
    const query = z.union([workRead, z.strictObject({})]).parse(req.query);
    const file = "path" in query ? query : undefined;
    const row = await readSandbox(req.principal, sessionId);
    if (row?.target.cloud?.storage !== "agenticfs") return reply.code(404).send();
    if (row.saved?.state !== "running" || !row.saved.sandboxScope)
      return reply.code(409).send({ code: "VOLUME_OFFLINE" });
    const { id, sandboxScope } = row.saved;
    const nodes = await candidatesFor(row.target, sandboxScope);
    for (const node of nodes) {
      const result = await fetch(`${node.endpoint}/volume`, {
        method: "POST",
        headers,
        redirect: "error",
        signal: AbortSignal.timeout(29000),
        body: JSON.stringify({ sessionId, id, sandboxScope, target: row.target, path: file?.path }),
      })
        .then(async (res) => {
          if (!res.ok) {
            await res.body?.cancel();
            return;
          }
          return volumeReply.parse(await res.json());
        })
        .catch(() => undefined);
      if (!result || result.state === "unavailable") continue;
      if (result.state === "overflow") return reply.code(413).send();
      if (result.state === "missing") return reply.code(404).send();
      if (!("revision" in result)) continue;
      const version = createHash("sha256").update(`${id}:${result.revision}`).digest("hex");
      if (result.state === "list" && !file)
        return { version, entries: result.entries, running: row.busy, skipped: result.skipped };
      if (result.state === "file" && file) {
        if (file.version !== version) return reply.code(409).send();
        return sendDownload(
          reply,
          file.path.slice(file.path.lastIndexOf("/") + 1),
          Buffer.from(result.content, "base64"),
        );
      }
    }
    return reply.code(503).send();
  });
}
