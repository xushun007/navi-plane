import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import WebSocket from "ws";

it("serves authenticated assets, streams and downloads over a verified HTTPS connection", async () => {
  const db = process.env.NAVI_TEST_DATABASE_URL;
  if (!db) throw Error("Provide an isolated NAVI_TEST_DATABASE_URL with credentials");
  const dir = mkdtempSync(join(tmpdir(), "navi-https-"));
  const key = join(dir, "key.pem");
  const cert = join(dir, "cert.pem");
  const file = join(dir, "users.json");
  const tenantId = randomUUID();
  const users = ["owner", "peer"].map((username) => ({
    tenantId,
    username,
    ownerId: username,
    password: randomUUID(),
  }));
  const auth = users.map(
    (u) => `Basic ${Buffer.from(`${u.username}:${u.password}`).toString("base64")}`,
  );
  try {
    execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-days",
        "1",
        "-subj",
        "/CN=localhost",
        "-addext",
        "subjectAltName=IP:127.0.0.1",
        "-keyout",
        key,
        "-out",
        cert,
      ],
      { stdio: "ignore" },
    );
    writeFileSync(file, JSON.stringify(users));
    const ca = readFileSync(cert);
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("NAVI_USERS", "");
    vi.stubEnv("NAVI_USERS_FILE", "");
    vi.stubEnv("DATABASE_URL", db);
    vi.stubEnv("NAVI_ARTIFACT_DIR", join(dir, "files"));
    vi.stubEnv("NAVI_TLS_KEY", key);
    vi.stubEnv("NAVI_TLS_CERT", cert);
    vi.stubEnv("LOG_LEVEL", "silent");
    vi.stubEnv("NAVI_PREVIEW", "0");
    vi.stubEnv("AGENT_URLS", "http://127.0.0.1:1");
    const { createLocalIdentity } = await import("../../apps/control-plane/src/identity/local.ts");
    expect(createLocalIdentity).toThrow(/NAVI_USERS_FILE/);
    vi.stubEnv("NAVI_USERS_FILE", file);
    vi.stubEnv("AGENT_TOKEN", "local-demo");
    expect(createLocalIdentity).toThrow(/AGENT_TOKEN/);
    vi.stubEnv("AGENT_TOKEN", randomUUID());
    const { productionEntry } = await import("../../apps/control-plane/src/http/production.ts");
    expect(() => productionEntry({ ...process.env, NAVI_TLS_KEY: "" })).toThrow(/TLS/);
    expect(() =>
      productionEntry({ ...process.env, DATABASE_URL: "postgres://user:demo@localhost/db" }),
    ).toThrow(/credentials/);
    const { app } = await import("../../apps/control-plane/src/http/app.ts");
    const store = await import("../../apps/control-plane/src/storage.ts");
    try {
      const origin = await app.listen({ host: "127.0.0.1", port: 0 });
      expect(origin).toMatch(/^https:/);
      async function call(path: string, i = 0, originHeader?: string) {
        const req = request(origin + path, {
          ca,
          agent: false,
          method: originHeader ? "POST" : "GET",
          headers: {
            ...(auth[i] && { authorization: auth[i] }),
            ...(originHeader && { origin: originHeader }),
          },
        });
        req.end();
        const [res] = await once(req, "response");
        let body = "";
        for await (const chunk of res) body += chunk;
        return { status: res.statusCode, body };
      }
      expect((await call("/", -1)).status).toBe(401);
      expect((await call("/v1/me", -1)).status).toBe(401);
      expect((await call("/v1/runs", 0, "https://foreign.invalid")).status).toBe(403);
      expect((await call("/v1/runs", 0, origin)).status).toBe(400);
      const page = await call("/");
      expect(page.status).toBe(200);
      const js = page.body.match(/src="(\/assets\/[^"]+.js)"/)?.[1];
      if (!js) throw Error("missing built entry");
      expect((await call(js)).status).toBe(200);
      expect((await call("/assets/missing.js")).status).toBe(404);
      expect(await call("/dashboard")).toEqual(page);
      const actor = users[0];
      const { id } = await store.createSession(actor, null);
      expect(await call(`/c/${id}`)).toEqual(page);
      const submitted = await store.submit(actor, id, "test", randomUUID());
      if (!submitted || typeof submitted === "string") throw Error("missing submission");
      const lease = await store.claim(submitted.data.id);
      if (!lease) throw Error("missing lease");
      await store.succeed(lease, null, undefined, [{ name: "test.txt", content: "private" }]);
      const run = await store.getRun(actor, lease.id);
      const path = `/v1/sessions/${id}/files/${run?.files[0].id}`;
      expect(await call(path)).toEqual({ status: 200, body: "private" });
      expect((await call(path, 1)).status).toBe(404);
      const events = `/v1/runs/${lease.id}/events`;
      expect((await call(events)).body).toContain("run.finished");
      const cursor = await store.eventCursor(actor, lease.id);
      expect((await call(`${events}?after=${cursor?.sequence}`)).status).toBe(204);
      const socket = new WebSocket(
        `${origin.replace("https:", "wss:")}/v1/sessions/${id}/terminal`,
        { ca, origin, headers: { authorization: auth[0] } },
      );
      const message = once(socket, "message");
      await once(socket, "open");
      expect(JSON.parse((await message)[0].toString()).type).toBe("error");
      await once(socket, "close");
    } finally {
      await app.close();
      await store.closeStore();
    }
  } finally {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true });
  }
}, 20000);
