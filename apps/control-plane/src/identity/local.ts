import { createHash, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import type { Identity as Principal } from "@navi/protocol/public";
import { z } from "zod";
import { type IdentityProvider, localPrincipal } from "./provider.ts";

const id = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/);
const users = z
  .array(
    z.strictObject({
      username: id,
      manageRuntimes: z.boolean().optional(),
      password: z.string().refine((value) => [...value.trim()].length >= 16),
      tenantId: id.refine((value) => value !== localPrincipal.tenantId),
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
  const operators = new Set<string>();
  try {
    for (const { username, password, tenantId, ownerId, manageRuntimes } of users.parse(
      JSON.parse(raw),
    )) {
      const key = `${tenantId}:${ownerId}`;
      if (accounts.has(username) || principals.has(key)) throw new Error();
      principals.add(key);
      if (manageRuntimes) operators.add(key);
      accounts.set(username, {
        principal: Object.freeze({ tenantId, ownerId }),
        hash: digest(Buffer.from(`${username}:${password}`).toString("base64")),
      });
    }
  } catch {
    // Parser errors may include credentials.
    throw new Error("Invalid NAVI_USERS configuration");
  }
  return { entries: [...accounts.values()], principals, operators };
}

export function createLocalIdentity(): IdentityProvider {
  const accounts = loadAccounts();
  return {
    challenge: accounts ? 'Basic realm="NaviPlane", charset="UTF-8"' : undefined,
    async authenticate(authorization) {
      if (!accounts) return localPrincipal;
      const encoded = /^Basic +([A-Za-z0-9+/]+={0,2})$/i.exec(authorization ?? "")?.[1];
      const hash = digest(encoded ?? "");
      return accounts.entries.find((entry) => timingSafeEqual(entry.hash, hash))?.principal;
    },
    canManageRuntimes({ tenantId, ownerId }) {
      return accounts?.operators.has(`${tenantId}:${ownerId}`) ?? false;
    },
    isEnabled({ tenantId, ownerId }) {
      if (!accounts)
        return tenantId === localPrincipal.tenantId && ownerId === localPrincipal.ownerId;
      return accounts.principals.has(`${tenantId}:${ownerId}`);
    },
  };
}
