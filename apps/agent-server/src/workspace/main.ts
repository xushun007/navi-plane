import { workspaceServer } from "./server.ts";

if (!process.env.NAVI_DATA_DIR && !process.env.NAVI_AGENTICFS_ROOT)
  throw new Error("Set NAVI_DATA_DIR or NAVI_AGENTICFS_ROOT");
const app = workspaceServer(process.env.NAVI_WORKSPACE_TOKEN ?? "");
await app.listen({
  host: process.env.HOST || "127.0.0.1",
  port: Number(process.env.NAVI_WORKSPACE_PORT || 4316),
});
