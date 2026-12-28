import { isUtf8 } from "node:buffer";
import { workspaceReply, workspaceRequest } from "@navi/protocol/internal";
import {
  localWorkspaceLimits,
  type WorkEntry,
  workPath,
  workspaceLimits,
} from "@navi/protocol/public";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { z } from "zod";
import { compareWork } from "./changes.ts";
import type { shellState } from "./work-file.ts";
import { openWorkState, WorkspaceError } from "./workspace.ts";

function describe(state: z.infer<typeof shellState>) {
  const entries = new Map<string, WorkEntry>();
  function add(name: string, data?: Buffer) {
    const path = workPath.parse(name.slice("/work/".length));
    if (entries.has(path)) throw new WorkspaceError();
    const bytes = data?.length ?? 0;
    entries.set(path, {
      path,
      kind: data ? "file" : "directory",
      bytes,
      text: !!data && isUtf8(data) && !data.includes(0),
    });
  }
  for (const dir of state.directories) add(dir);
  for (const [name, content] of state.files) add(name, Buffer.from(content, "base64"));
  for (const path of entries.keys()) {
    const i = path.lastIndexOf("/");
    if (i >= 0 && entries.get(path.slice(0, i))?.kind !== "directory") throw new WorkspaceError();
  }
  return entries;
}

export async function workspaceHandler(req: FastifyRequest, reply: FastifyReply) {
  const parsed = workspaceRequest.safeParse(req.body);
  if (!parsed.success) {
    const oversized = parsed.error.issues.some(
      (issue) => issue.code === "too_big" && issue.path[0] === "content",
    );
    return reply.code(oversized ? 413 : 400).send();
  }
  const input = parsed.data;
  if (input.action === "edit") return reply.code(403).send({ code: "READ_ONLY" });
  try {
    const workspace = await openWorkState(input, {
      allowEmpty: input.action === "restore" || input.action === "import",
    });
    const entries = describe(workspace?.state ?? { files: [], directories: [] });
    if (input.action === "import") {
      if (!workspace) throw new WorkspaceError();
      const { name, content } = input.file;
      if (!workPath.safeParse(name).success || name.startsWith(".")) return reply.code(400).send();
      const canonical = (value: string) => value.normalize("NFC").toLowerCase();
      const key = canonical(name);
      for (const path of entries.keys()) if (canonical(path) === key) return reply.code(409).send();
      const limits = input.cloud ? workspaceLimits : localWorkspaceLimits;
      const data = Buffer.from(content);
      let total = data.length;
      for (const entry of entries.values()) total += entry.bytes;
      if (
        entries.size >= limits.maxEntries ||
        total > limits.maxBytes ||
        data.length > limits.maxFileBytes
      )
        return reply.code(413).send();
      workspace.state.files.push([`/work/${name}`, data.toString("base64")]);
      return workspaceReply.parse({ action: "import", checkpoint: await workspace.save() });
    }
    if (input.action === "restore") {
      if (!workspace) throw new WorkspaceError();
      return workspaceReply.parse({ action: "restore", checkpoint: await workspace.save() });
    }
    if (input.action === "compare") {
      const end = await openWorkState({ ...input, workCheckpoint: input.end });
      if (!end) throw new WorkspaceError();
      describe(end.state);
      const result = compareWork(
        workspace?.state ?? { files: [], directories: [] },
        end.state,
        input.path,
      );
      if (!result) return reply.code(404).send();
      return workspaceReply.parse({ action: "compare", result });
    }
    if (input.action === "list")
      return workspaceReply.parse({ action: "list", entries: [...entries.values()] });
    const entry = entries.get(input.path);
    const file = workspace?.state.files.find(([name]) => name === `/work/${input.path}`);
    if (!workspace || !entry || !file) return reply.code(404).send();
    return workspaceReply.parse({ action: "read", data: file[1] });
  } catch (error) {
    if (
      (input.action === "compare" || input.action === "restore") &&
      error instanceof Error &&
      "code" in error &&
      error.code === "ENOENT"
    )
      return reply.code(410).send();
    return reply.code(503).send();
  }
}
