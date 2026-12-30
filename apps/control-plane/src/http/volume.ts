import { createHash } from "node:crypto";
import { volumeImportResult, volumeReply } from "@navi/protocol/internal";
import { type Artifact, workRead } from "@navi/protocol/public";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { addresses, candidatesFor, headers } from "../modules/scheduling/registry.ts";
import {
  abandonSandbox,
  deferInspection,
  readSandbox,
  reserveTerminal,
  updateTerminal,
} from "../storage.ts";
import { sendDownload } from "./download.ts";

// A dedicated reader may be in the storage VPC, separate from checkpoint storage.
function volumeEndpoint() {
  const url = process.env.NAVI_VOLUME_URL;
  if (!url) return;
  const endpoints = addresses(url);
  const token = process.env.NAVI_WORKSPACE_TOKEN;
  if (endpoints.length !== 1 || !token || token.trim().length < 24)
    throw Error("Invalid volume reader configuration");
  return {
    endpoint: endpoints[0],
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
  };
}
const reader = volumeEndpoint();

export function registerVolume(app: FastifyInstance) {
  app.get("/v1/sessions/:id/workspace/volume", async (req, reply) => {
    reply.header("Cache-Control", "private, no-store");
    const { id: sessionId } = z.object({ id: z.uuid() }).parse(req.params);
    const query = z.union([workRead, z.strictObject({})]).parse(req.query);
    const file = "path" in query ? workRead.parse(query) : undefined;
    const result = await readVolume(req.principal, sessionId, file);
    if (typeof result === "string") {
      if (result === "offline") return reply.code(409).send({ code: "VOLUME_OFFLINE" });
      return reply.code(volumeStatus[result]).send();
    }
    if (Buffer.isBuffer(result) && file)
      return sendDownload(reply, file.path.slice(file.path.lastIndexOf("/") + 1), result);
    return result;
  });
}

export const volumeStatus = {
  offline: 409,
  stale: 409,
  missing: 404,
  overflow: 413,
  unavailable: 503,
};
export async function readVolume(
  principal: FastifyRequest["principal"],
  sessionId: string,
  file?: z.infer<typeof workRead>,
) {
  const row = await readSandbox(principal, sessionId);
  if (row?.target.cloud?.storage !== "agenticfs") return "missing" as const;
  if (!row.saved?.sandboxScope) return "offline" as const;
  const { id, sandboxScope } = row.saved;
  const running = row.saved.state === "running";
  if (!running && !reader) return "offline" as const;
  // Never probe or reconnect compute for a paused or released binding.
  const live = running ? await candidatesFor(row.target, sandboxScope) : [];
  const nodes = live.map(({ endpoint }) => ({ endpoint, headers, mounted: false }));
  if (reader) nodes.push({ ...reader, mounted: true });
  for (const node of nodes) {
    const { mounted } = node;
    const result = await fetch(`${node.endpoint}/volume`, {
      method: "POST",
      headers: node.headers,
      redirect: "error",
      signal: AbortSignal.timeout(29000),
      body: JSON.stringify({
        sessionId: row.workspaceKey,
        id,
        sandboxScope,
        storageScope: mounted ? row.storageScope : undefined,
        target: row.target,
        path: file?.path,
      }),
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
    if (result.state === "overflow") return "overflow" as const;
    if (result.state === "missing") return "missing" as const;
    if (!("revision" in result)) continue;
    const key = mounted ? `mount:${sessionId}:${row.target.ref}` : id;
    const version = createHash("sha256").update(`${key}:${result.revision}`).digest("hex");
    if (result.state === "list" && !file)
      return {
        version,
        entries: result.entries,
        running: row.busy,
        skipped: result.skipped,
        volumeState: mounted ? ("mounted" as const) : ("live" as const),
      };
    if (result.state === "file" && file) {
      if (file.version !== version) return "stale" as const;
      return Buffer.from(result.content, "base64");
    }
  }
  return "unavailable" as const;
}

// Use the same exclusive writer as terminal edits. Only retry discovery before
// dispatch. A lost response must fence the session until release.
export async function importVolume(
  principal: FastifyRequest["principal"],
  sessionId: string,
  version: string,
  file: Artifact,
) {
  const claim = await reserveTerminal(principal, sessionId);
  if (typeof claim === "number") return "unavailable";
  const { id, target, sandboxScope } = claim.request;
  const nodes = await candidatesFor(target, sandboxScope);
  let endpoint: string | undefined;
  for (const node of nodes) {
    const found = await fetch(`${node.endpoint}/volume`, {
      method: "POST",
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(12000),
      body: JSON.stringify({ sessionId: claim.workspaceKey, id, target, sandboxScope }),
    })
      .then(async (res) => {
        if (!res.ok) {
          await res.body?.cancel();
          return false;
        }
        return volumeReply.parse(await res.json()).state === "list";
      })
      .catch(() => false);
    if (found) {
      endpoint = node.endpoint;
      break;
    }
  }
  if (!endpoint || !(await updateTerminal(claim, { type: "service" }))) {
    await abandonSandbox(sessionId, claim.token);
    return "unavailable";
  }
  const result = await fetch(`${endpoint}/volume/import`, {
    method: "POST",
    headers,
    redirect: "error",
    signal: AbortSignal.timeout(40000),
    body: JSON.stringify({
      sessionId: claim.workspaceKey,
      id,
      target,
      sandboxScope,
      file,
      version,
    }),
  })
    .then(async (res) =>
      res.ok ? volumeImportResult.parse(await res.json()) : ("unknown" as const),
    )
    .catch(() => "unknown" as const);
  if (result !== "unknown" && (await updateTerminal(claim, { type: "closed" }))) return result;
  await deferInspection(sessionId, claim.token);
  return "unknown";
}
