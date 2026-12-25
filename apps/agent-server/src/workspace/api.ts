import { isUtf8 } from "node:buffer";
import { workspaceReply, workspaceRequest } from "@navi/protocol/internal";
import { type WorkEntry, workPath } from "@navi/protocol/public";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { z } from "zod";
import type { shellState } from "./work-file.ts";
import { openWorkState, WorkspaceError } from "./workspace.ts";

function describe(state: z.infer<typeof shellState>) {
  const entries = new Map<string, WorkEntry>();
  let total = 0;
  function add(name: string, data?: Buffer) {
    const path = workPath.parse(name.slice("/work/".length));
    if (entries.has(path)) throw new WorkspaceError();
    const bytes = data?.length ?? 0;
    total += bytes;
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
  if (entries.size > 256 || total > 2097152) throw new WorkspaceError();
  return { entries, total };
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
    const workspace = await openWorkState(input);
    const { entries } = describe(workspace?.state ?? { files: [], directories: [] });
    if (input.action === "list")
      return workspaceReply.parse({ action: "list", entries: [...entries.values()] });
    const entry = entries.get(input.path);
    const file = workspace?.state.files.find(([name]) => name === `/work/${input.path}`);
    if (!workspace || !entry || !file) return reply.code(404).send();
    return workspaceReply.parse({ action: "read", data: file[1] });
  } catch {
    return reply.code(503).send();
  }
}
