import { execFile } from "node:child_process";
import { isAbsolute } from "node:path";
import { promisify } from "node:util";
import { volumeLookup, volumeReply } from "@navi/protocol/internal";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { volumeReader } from "./volume-reader.ts";

const execute = promisify(execFile);
const config = z.object({
  root: z.string().refine((path) => isAbsolute(path) && path !== "/"),
  scope: z.hash("sha256"),
  targets: z.array(z.hash("sha256")).min(1),
});
export function mountedReader(path?: string) {
  return volumeReader(
    `base = os.open(sys.argv[1],flags)
if not (os.fstatvfs(base).f_flag & os.ST_RDONLY):
    raise ValueError()
root = os.open(sys.argv[2],flags,dir_fd=base)
if os.fstat(root).st_dev != os.fstat(base).st_dev:
    raise ValueError()`,
    path,
  );
}

export function registerMountedVolume(app: FastifyInstance) {
  const root = process.env.NAVI_AGENTICFS_ROOT;
  if (!root) return;
  const mount = config.parse({
    root,
    scope: process.env.NAVI_AGENTICFS_SCOPE,
    targets: process.env.NAVI_AGENTICFS_TARGETS?.split(",").map((v) => v.trim()),
  });
  let active = 0;
  app.post("/volume", async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    const input = volumeLookup.safeParse(req.body);
    if (!input.success) return reply.code(400).send();
    const { target, sessionId, sandboxScope, path } = input.data;
    if (
      target.cloud?.storage !== "agenticfs" ||
      !mount.targets.includes(target.ref) ||
      (input.data.storageScope ?? sandboxScope) !== mount.scope
    )
      return reply.code(403).send();
    if (active >= 4) return reply.code(503).send();
    active++;
    try {
      const folder = sessionId.replaceAll("-", "");
      const { stdout } = await execute(
        "/usr/bin/python3",
        ["-I", "-S", "-c", mountedReader(path), mount.root, folder],
        {
          timeout: 22000,
          killSignal: "SIGKILL",
          maxBuffer: 32 * 1024 * 1024,
          env: { LANG: "C.UTF-8" },
        },
      );
      return volumeReply.parse(JSON.parse(stdout));
    } catch {
      return { state: "unavailable" };
    } finally {
      active--;
    }
  });
}
