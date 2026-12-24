import { defineConfig } from "vite";
export default defineConfig({
  server: {
    port: 4173,
    strictPort: true,
    fs: { deny: [".env", ".env.*", "*.{crt,pem}", "**/.git/**", "**/.local/**"] },
    host: process.env.HOST || "127.0.0.1",
    // Keep the browser-facing host for the control plane's same-origin check.
    proxy: {
      "/v1": { target: process.env.CONTROL_URL || "http://127.0.0.1:4311", changeOrigin: false },
    },
  },
});
