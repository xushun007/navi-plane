import { defineConfig } from "vite";
export default defineConfig({
  server: {
    port: 4173,
    strictPort: true,
    fs: { deny: [".env", ".env.*", "*.{crt,pem}", "**/.git/**", "**/.local/**"] },
    host: process.env.HOST || "127.0.0.1",
    proxy: { "/v1": process.env.CONTROL_URL || "http://127.0.0.1:4311" },
  },
});
