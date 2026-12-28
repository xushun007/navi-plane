import Fastify from "fastify";
import { workspaceHandler } from "./api.ts";
import { registerMountedVolume } from "./mounted.ts";

// This process mounts only the workspace volume. No model or sandbox credentials.
export function workspaceServer(token: string) {
  if (token.trim().length < 24)
    throw new Error("Set NAVI_WORKSPACE_TOKEN (at least 24 characters)");
  const app = Fastify();
  app.addHook("onRequest", async (req, reply) => {
    if (req.headers.authorization !== `Bearer ${token}`) return reply.code(403).send();
  });
  if (process.env.NAVI_DATA_DIR || !process.env.NAVI_AGENTICFS_ROOT)
    app.post("/workspace", workspaceHandler);
  registerMountedVolume(app);
  return app;
}
