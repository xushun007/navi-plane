import { readdirSync, readFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { createSecureContext } from "node:tls";
import { fileURLToPath } from "node:url";
import type { FastifyInstance } from "fastify";

// Serve only the trusted build output. No request path is joined to the filesystem.
export function productionEntry(env: NodeJS.ProcessEnv) {
  const {
    NAVI_TLS_KEY: key,
    NAVI_TLS_CERT: cert,
    DATABASE_URL: db,
    NAVI_ARTIFACT_DIR: files,
  } = env;
  if (!key || !cert || !isAbsolute(key) || !isAbsolute(cert))
    throw Error("Set absolute NAVI_TLS_KEY and NAVI_TLS_CERT paths");
  if (!files || !isAbsolute(files)) throw Error("Set an absolute NAVI_ARTIFACT_DIR");
  if (env.NAVI_PREVIEW === "1") throw Error("Disable the development preview gateway");
  if (!db || !URL.canParse(db)) throw Error("Set DATABASE_URL");
  const url = new URL(db);
  if (
    !["postgres:", "postgresql:"].includes(url.protocol) ||
    !url.hostname ||
    !url.username ||
    !url.password ||
    decodeURIComponent(url.password) === "demo" ||
    url.pathname.length < 2
  )
    throw Error("Set explicit PostgreSQL credentials and database");
  const https = { key: readFileSync(key), cert: readFileSync(cert) };
  createSecureContext(https);
  const dist = fileURLToPath(new URL("../../../web/dist/", import.meta.url));
  const index = readFileSync(join(dist, "index.html"));
  const assets = new Map<string, Buffer>();
  for (const entry of readdirSync(join(dist, "assets"), { withFileTypes: true })) {
    if (entry.isFile() && /^[\w.-]+\.(css|js)$/.test(entry.name))
      assets.set(entry.name, readFileSync(join(dist, "assets", entry.name)));
  }
  if (!assets.size) throw Error("Build the Web app first");
  return {
    https,
    register(app: FastifyInstance) {
      app.addHook("onSend", async (_request, reply, payload) => {
        reply
          .header("X-Content-Type-Options", "nosniff")
          .header("Referrer-Policy", "no-referrer")
          .header("X-Frame-Options", "DENY");
        return payload;
      });
      for (const path of ["/", "/dashboard", "/dashboard/", "/c/:id"]) {
        app.get(path, async (_req, reply) => reply.type("text/html; charset=utf-8").send(index));
      }
      app.get<{ Params: { name: string } }>("/assets/:name", async (req, reply) => {
        const { name } = req.params;
        const data = assets.get(name);
        if (!data) return reply.code(404).send();
        return reply.type(name.endsWith(".css") ? "text/css" : "text/javascript").send(data);
      });
    },
  };
}

export const entry =
  process.env.NODE_ENV === "production" ? productionEntry(process.env) : undefined;
