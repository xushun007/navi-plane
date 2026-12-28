import { workspaceServer } from "./server.ts";

if (!process.env.NAVI_DATA_DIR) throw new Error("Set NAVI_DATA_DIR to the shared workspace volume");
const app = workspaceServer(process.env.NAVI_WORKSPACE_TOKEN ?? "");
await app.listen({
  host: process.env.HOST || "127.0.0.1",
  port: Number(process.env.NAVI_WORKSPACE_PORT || 4316),
});
