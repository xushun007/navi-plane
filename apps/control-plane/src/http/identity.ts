import { createHash, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import type { Identity as Principal } from "@navi/protocol/public";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
export const localPrincipal: Principal = Object.freeze({ tenantId: "local", ownerId: "local" });

declare module "fastify" {
  interface FastifyRequest {
    principal: Principal;
  }
}

const id = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/);
const users = z
  .array(
    z.strictObject({
      username: id,
      password: z.string().refine((value) => [...value.trim()].length >= 16),
      tenantId: id.refine((value) => value !== "local"),
      ownerId: id,
    }),
  )
  .min(1);

function readUsers() {
  if (process.env.NAVI_USERS !== undefined) return process.env.NAVI_USERS;
  try {
    return parseEnv(readFileSync(new URL("../../../../.env", import.meta.url), "utf8")).NAVI_USERS;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return;
    throw new Error("Cannot read NAVI_USERS from .env");
  }
}

function digest(credentials: string) {
  return createHash("sha256").update(credentials).digest();
}

function loadAccounts() {
  const raw = readUsers();
  if (raw === undefined || raw === "") return null;
  const token = process.env.AGENT_TOKEN;
  if (!token || token === "local-demo" || !/^[!-~]{16,}$/.test(token))
    throw new Error("Set a strong AGENT_TOKEN for multi-user mode");
  const accounts = new Map<string, { principal: Principal; hash: Buffer }>();
  const principals = new Set<string>();
  try {
    for (const { username, password, tenantId, ownerId } of users.parse(JSON.parse(raw))) {
      const key = `${tenantId}:${ownerId}`;
      if (accounts.has(username) || principals.has(key)) throw new Error();
      principals.add(key);
      accounts.set(username, {
        principal: Object.freeze({ tenantId, ownerId }),
        hash: digest(Buffer.from(`${username}:${password}`).toString("base64")),
      });
    }
  } catch {
    // Parser errors may include credentials.
    throw new Error("Invalid NAVI_USERS configuration");
  }
  return [...accounts.values()];
}

function isCrossOriginWrite(req: FastifyRequest) {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return false;
  const site = req.headers["sec-fetch-site"];
  if (site && site !== "same-origin" && site !== "none") return true;
  const origin = req.headers.origin;
  return origin !== undefined && origin !== `${req.protocol}://${req.host}`;
}

export function installIdentity(app: FastifyInstance) {
  const accounts = loadAccounts();
  app.decorateRequest("principal");
  app.addHook("onSend", async (_req, reply, payload) => {
    reply.header("Cache-Control", "private, no-store, no-transform");
    return payload;
  });
  app.addHook("onRequest", async (req, reply) => {
    if (isCrossOriginWrite(req)) return reply.code(403).send({ code: "CROSS_ORIGIN" });
    if (!accounts) {
      req.principal = localPrincipal;
      return;
    }
    const encoded = /^Basic +([A-Za-z0-9+/]+={0,2})$/i.exec(req.headers.authorization ?? "")?.[1];
    const hash = digest(encoded ?? "");
    const account = accounts.find((entry) => timingSafeEqual(entry.hash, hash));
    if (!account)
      return reply
        .code(401)
        .header("WWW-Authenticate", 'Basic realm="NaviPlane", charset="UTF-8"')
        .send({ code: "UNAUTHORIZED" });
    req.principal = account.principal;
  });
}

export function taskOwners() {
  const principals = loadAccounts()?.map((a) => a.principal) ?? [localPrincipal];
  return (actor: Principal) =>
    principals.some((p) => p.tenantId === actor.tenantId && p.ownerId === actor.ownerId);
}
