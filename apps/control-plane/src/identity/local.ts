import { createHash, timingSafeEqual } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import { parseEnv } from "node:util";
import type { Identity as Principal } from "@navi/protocol/public";
import { z } from "zod";
import { type IdentityProvider, localPrincipal } from "./provider.ts";

const id = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/);
const users = z
  .array(
    z.strictObject({
      username: id,
      disabled: z.boolean().optional(),
      manageRuntimes: z.boolean().optional(),
      password: z.string().refine((value) => [...value.trim()].length >= 16),
      tenantId: id.refine((value) => value !== localPrincipal.tenantId),
      ownerId: id,
    }),
  )
  .min(1);

function readUsers() {
  if (process.env.NAVI_USERS !== undefined || process.env.NAVI_USERS_FILE) return process.env;
  try {
    return parseEnv(readFileSync(new URL("../../../../.env", import.meta.url), "utf8"));
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return {};
    throw new Error("Cannot read NAVI_USERS from .env");
  }
}

function digest(credentials: string) {
  return createHash("sha256").update(credentials).digest();
}

function loadAccounts(read: () => string) {
  const token = process.env.AGENT_TOKEN;
  if (!token || token === "local-demo" || !/^[!-~]{16,}$/.test(token))
    throw new Error("Set a strong AGENT_TOKEN for multi-user mode");
  const usernames = new Set<string>();
  const entries: { principal: Principal; hash: Buffer }[] = [];
  const principals = new Set<string>();
  const enabled = new Set<string>();
  const operators = new Set<string>();
  try {
    for (const { username, password, tenantId, ownerId, manageRuntimes, disabled } of users.parse(
      JSON.parse(read()),
    )) {
      const key = `${tenantId}:${ownerId}`;
      if (usernames.has(username) || principals.has(key)) throw new Error();
      usernames.add(username);
      principals.add(key);
      if (disabled) continue;
      enabled.add(key);
      if (manageRuntimes) operators.add(key);
      entries.push({
        principal: Object.freeze({ tenantId, ownerId }),
        hash: digest(Buffer.from(`${username}:${password}`).toString("base64")),
      });
    }
  } catch {
    // Parser errors may include credentials.
    throw new Error("Invalid NAVI_USERS configuration");
  }
  return { entries, enabled, operators };
}

// Reopen on every check so permission changes and atomic rotations are visible.
// Inspect and read the same descriptor, never cache a failed or torn read.
function fileAccounts(path: string) {
  let cached: { version: string; accounts: ReturnType<typeof loadAccounts> } | undefined;
  function version(fd: number) {
    const stat = fstatSync(fd, { bigint: true });
    if (!stat.isFile()) throw Error();
    return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(":");
  }
  return () => {
    try {
      const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK);
      try {
        const before = version(fd);
        if (cached?.version === before) return cached.accounts;
        const accounts = loadAccounts(() => readFileSync(fd, "utf8"));
        if (before !== version(fd)) throw Error();
        cached = { version: before, accounts };
        return accounts;
      } finally {
        closeSync(fd);
      }
    } catch {
      cached = undefined;
      throw Error("Invalid NAVI_USERS configuration");
    }
  };
}

export function createLocalIdentity(): IdentityProvider {
  if (process.env.NODE_ENV === "production" && !process.env.NAVI_USERS_FILE)
    throw Error("Set NAVI_USERS_FILE for production");
  const { NAVI_USERS: raw, NAVI_USERS_FILE: file } = readUsers();
  if (file && (raw || !isAbsolute(file))) throw new Error("Invalid NAVI_USERS_FILE configuration");
  // Static deployments keep the startup snapshot. A local file must always be
  // readable and valid. Never reuse stale credentials or downgrade to local.
  const snapshot = raw ? loadAccounts(() => raw) : null;
  const current = file ? fileAccounts(file) : () => snapshot;
  return {
    challenge: current() ? 'Basic realm="NaviPlane", charset="UTF-8"' : undefined,
    async authenticate(authorization) {
      const accounts = current();
      if (!accounts) return localPrincipal;
      const encoded = /^Basic +([A-Za-z0-9+/]+={0,2})$/i.exec(authorization ?? "")?.[1];
      const hash = digest(encoded ?? "");
      return accounts.entries.find((entry) => timingSafeEqual(entry.hash, hash))?.principal;
    },
    canManageRuntimes({ tenantId, ownerId }) {
      return current()?.operators.has(`${tenantId}:${ownerId}`) ?? false;
    },
    isEnabled({ tenantId, ownerId }) {
      const accounts = current();
      if (!accounts)
        return tenantId === localPrincipal.tenantId && ownerId === localPrincipal.ownerId;
      return accounts.enabled.has(`${tenantId}:${ownerId}`);
    },
  };
}
