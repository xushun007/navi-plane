import { buildSync } from "esbuild";
import { defineConfig } from "vite";

// Only package trusted, locally installed dependencies. Project text never reaches Vite.
const runtime = "virtual:navi-react-runtime?raw";
export default defineConfig({
  plugins: [
    {
      name: "navi-react-runtime",
      resolveId(id) {
        if (id === runtime) return "\0navi-react-runtime";
      },
      load(id) {
        if (id !== "\0navi-react-runtime") return;
        const bundle = buildSync({
          stdin: {
            contents: `module.exports = new Map([
            ["react",require("react")],
            ["react/jsx-runtime",require("react/jsx-runtime")],
            ["react-dom",require("react-dom")],
            ["react-dom/client",require("react-dom/client")]
          ])`,
            resolveDir: import.meta.dirname,
          },
          platform: "browser",
          format: "iife",
          globalName: "naviModules",
          bundle: true,
          write: false,
          minify: true,
          define: { "process.env.NODE_ENV": '"production"' },
        });
        return `export default ${JSON.stringify(bundle.outputFiles[0].text)}`;
      },
    },
  ],
  server: {
    port: 4173,
    strictPort: true,
    fs: { deny: [".env", ".env.*", "*.{crt,pem}", "**/.git/**", "**/.local/**"] },
    host: process.env.HOST || "127.0.0.1",
    // Keep the browser-facing host for the control plane's same-origin check.
    proxy: {
      "/v1": {
        target: process.env.CONTROL_URL || "http://127.0.0.1:4311",
        changeOrigin: false,
        ws: true,
      },
    },
  },
});
