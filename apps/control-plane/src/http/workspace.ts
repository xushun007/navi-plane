import { type WorkspaceRequest, workspaceReply } from "@navi/protocol/internal";
import {
  artifact,
  workImport,
  workPath,
  workRead,
  workRestore,
  workUpload,
  workUploadLimit,
} from "@navi/protocol/public";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { addresses, headers, probe } from "../modules/scheduling/registry.ts";
import {
  commitWorkspace,
  download,
  getWorkspace,
  workHistory,
  workspaceVersion,
} from "../storage.ts";
import { sendDownload } from "./download.ts";
import { importVolume, readVolume, registerVolume, volumeStatus } from "./volume.ts";
import { registerWorkspaceCatalog } from "./workspace-catalog.ts";

const base = "/v1/sessions/:id/workspace";
const params = z.object({ id: z.uuid() });

function storageEndpoint() {
  const origin = process.env.NAVI_WORKSPACE_URL;
  if (!origin) return;
  const endpoints = addresses(origin);
  const token = process.env.NAVI_WORKSPACE_TOKEN;
  if (endpoints.length !== 1 || !token || token.trim().length < 24)
    throw new Error("Invalid workspace service configuration");
  return {
    endpoint: endpoints[0],
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
  };
}
const storage = storageEndpoint();

// The shared workspace volume is independent of model availability and execution capacity.
async function access(request: Exclude<WorkspaceRequest, { action: "edit" }>) {
  for (const node of storage ? [storage] : await probe()) {
    if (!node) continue;
    try {
      const res = await fetch(`${node.endpoint}/workspace`, {
        method: "POST",
        headers: storage?.headers ?? headers,
        body: JSON.stringify(request),
        redirect: "error",
        signal: AbortSignal.timeout(10000),
      });
      if (!res.ok) {
        await res.body?.cancel();
        if ([400, 404, 409, 410, 413].includes(res.status)) return res.status;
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
  registerWorkspaceCatalog(app);
  registerVolume(app);
  app.get(base, async (req, reply) => {
    const state = await getWorkspace(req.principal, params.parse(req.params).id);
    if (!state) return reply.code(404).send();
    if (state.workspace?.workRoot === "volume") {
      reply.header("Cache-Control", "private, no-store");
      const result = await readVolume(
        req.principal,
        state.workspace?.sessionId ?? state.ref.sessionId,
      );
      if (typeof result !== "string" && !Buffer.isBuffer(result))
        return {
          ...result,
          running: state.running,
          workspace: state.workspace,
        };
      if (result === "overflow") return reply.code(413).send();
      const saved =
        (result === "offline" || result === "unavailable") && state.ref.workCheckpoint
          ? await access({ ...state.storage, action: "list" })
          : undefined;
      if (saved !== undefined && (typeof saved === "number" || saved.action !== "list"))
        return reply.code(503).send();
      return {
        version: workspaceVersion(state.ref),
        running: state.running,
        workspace: state.workspace,
        entries: saved?.entries ?? [],
        volumeState: saved ? "snapshot" : result === "offline" ? "offline" : "unavailable",
      };
    }
    const result = await access({ ...state.storage, action: "list" });
    if (typeof result === "number") return reply.code(result).send();
    if (result.action !== "list") return reply.code(503).send();
    return {
      version: workspaceVersion(state.ref),
      running: state.running,
      entries: result.entries,
      workspace: state.workspace,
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
    if (state.workspace?.workRoot === "volume")
      return reply.code(409).send({ code: "VOLUME_DIRECT" });
    if (state.workspace && state.workspace.sessionId !== id)
      return reply.code(409).send({ code: "WORKSPACE_INACTIVE" });
    if (state.workspace?.status === "archived")
      return reply.code(409).send({ code: "WORKSPACE_ARCHIVED" });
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

  app.post(`${base}/import`, (req, reply) => addFile(req, reply, workImport.parse(req.body)));
  // JSON may expand a byte to a six-character escape. Leave room for the name and version.
  app.post(`${base}/upload`, { bodyLimit: 6 * workUploadLimit + 2048 }, (req, reply) =>
    addFile(req, reply, workUpload.parse(req.body)),
  );

  async function addFile(
    req: FastifyRequest,
    reply: FastifyReply,
    input: z.infer<typeof workImport> | z.infer<typeof workUpload>,
  ) {
    const { id } = params.parse(req.params);
    const { version } = input;
    const state = await getWorkspace(req.principal, id);
    if (!state) return reply.code(404).send();
    const direct = state.workspace?.workRoot === "volume";
    if (state.workspace && state.workspace.sessionId !== id)
      return reply.code(409).send({ code: "WORKSPACE_INACTIVE" });
    if (state.workspace?.status === "archived")
      return reply.code(409).send({ code: "WORKSPACE_ARCHIVED" });
    if (state.running) return reply.code(409).send({ code: "SESSION_BUSY" });
    if (!direct && workspaceVersion(state.ref) !== version)
      return reply.code(409).send({ code: "STALE_VERSION" });
    let file: z.infer<typeof artifact>;
    if ("fileId" in input) {
      const source = await download(req.principal, id, input.fileId, true);
      if (!source) return reply.code(404).send();
      const parsed = artifact.safeParse({
        name: source.name,
        content: source.data.toString("utf8"),
      });
      if (!parsed.success || !Buffer.from(parsed.data.content).equals(source.data))
        return reply.code(400).send();
      file = parsed.data;
    } else {
      file = { name: input.name, content: input.content };
    }
    if (direct) {
      const status = await importVolume(req.principal, id, version, file);
      if (status === "imported") return { imported: true };
      if (status === "conflict" || status === "stale")
        return reply
          .code(409)
          .send({ code: status === "conflict" ? "PATH_EXISTS" : "STALE_VERSION" });
      return reply.code(503).send({ code: "IMPORT_UNCONFIRMED" });
    }
    const result = await access({
      ...state.storage,
      action: "import",
      file,
      cloud: !!state.workspace,
    });
    if (result === 409) return reply.code(409).send({ code: "PATH_EXISTS" });
    if (typeof result === "number") return reply.code(result).send();
    if (result.action !== "import") return reply.code(503).send();
    const conflict = await commitWorkspace(req.principal, state.ref, result.checkpoint);
    if (conflict) return reply.code(409).send({ code: conflict });
    return { version: workspaceVersion({ ...state.ref, workCheckpoint: result.checkpoint }) };
  }

  app.put(`${base}/file`, (_req, reply) => reply.code(403).send({ code: "READ_ONLY" }));
  app.get(`${base}/file`, async (req, reply) => {
    const file = workRead.parse(req.query);
    const state = await getWorkspace(req.principal, params.parse(req.params).id);
    if (!state) return reply.code(404).send();
    if (
      state.workspace?.workRoot === "volume" &&
      (!state.ref.workCheckpoint || workspaceVersion(state.ref) !== file.version)
    ) {
      const result = await readVolume(
        req.principal,
        state.workspace?.sessionId ?? state.ref.sessionId,
        file,
      );
      if (typeof result === "string") return reply.code(volumeStatus[result]).send();
      if (!Buffer.isBuffer(result)) return reply.code(503).send();
      return sendDownload(reply, file.path.slice(file.path.lastIndexOf("/") + 1), result);
    }
    if (workspaceVersion(state.ref) !== file.version)
      return reply.code(409).send({ code: "STALE_VERSION" });
    const result = await access({ ...state.storage, path: file.path, action: "read" });
    if (typeof result === "number") return reply.code(result).send();
    if (result.action !== "read") return reply.code(503).send();
    return sendDownload(
      reply,
      file.path.slice(file.path.lastIndexOf("/") + 1),
      Buffer.from(result.data, "base64"),
    );
  });
}
