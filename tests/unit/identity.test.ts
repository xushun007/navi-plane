import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { installIdentity } from "../../apps/control-plane/src/http/identity.ts";
import { createLocalIdentity } from "../../apps/control-plane/src/identity/local.ts";
import { localPrincipal } from "../../apps/control-plane/src/identity/provider.ts";

// Resolve Fastify from the workspace that owns the dependency.
const Fastify: () => Parameters<typeof installIdentity>[0] = createRequire(
  new URL("../../apps/control-plane/package.json", import.meta.url),
)("fastify");
vi.mock("node:fs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:fs")>()),
  readFileSync: vi.fn(),
}));

const alice = {
  username: "alice",
  password: "unit-only:password-A",
  tenantId: "team",
  ownerId: "A",
};
const bob = { username: "bob", password: "unit-only:password-B", tenantId: "other", ownerId: "A" };
const users = JSON.stringify([alice, bob]);
function basic(user = alice) {
  return `Basic ${Buffer.from(`${user.username}:${user.password}`).toString("base64")}`;
}

function server(provider = createLocalIdentity()) {
  const app = Fastify();
  installIdentity(app, provider);
  app.get("/v1/session", async (req, reply) => {
    reply.header("Cache-Control", "no-cache, no-transform");
    return req.principal;
  });
  app.post("/v1/session", async (req) => req.principal);
  return app;
}

beforeEach(() => {
  vi.stubEnv("NAVI_USERS", users);
  vi.stubEnv("AGENT_TOKEN", "test-service-token");
  vi.mocked(readFileSync).mockReturnValue(`NAVI_USERS='${users}'`);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

it("uses the root .env only if NAVI_USERS is absent and honors an explicit empty override", async () => {
  vi.stubEnv("NAVI_USERS", undefined);
  const authenticated = server();
  expect((await authenticated.inject("/v1/session")).statusCode).toBe(401);
  await authenticated.close();
  vi.stubEnv("NAVI_USERS", "");
  vi.stubEnv("AGENT_TOKEN", undefined);
  const local = server();
  const reply = await local.inject({ url: "/v1/session", headers: { authorization: basic() } });
  expect(reply.json()).toEqual(localPrincipal);
  expect(reply.headers["cache-control"]).toContain("no-store");
  expect(readFileSync).toHaveBeenCalledTimes(1);
  await local.close();
});

it("challenges missing and invalid credentials before parsing the body", async () => {
  const app = server();
  for (const authorization of [
    undefined,
    "Bearer test-service-token",
    basic({ ...alice, password: bob.password }),
    `${basic()}!`,
  ]) {
    const reply = await app.inject({
      url: "/v1/session",
      method: "POST",
      headers: { ...(authorization ? { authorization } : {}), "content-type": "application/json" },
      payload: "{",
    });
    expect(reply.statusCode).toBe(401);
    expect(reply.headers["www-authenticate"]).toContain('Basic realm="NaviPlane"');
    expect(reply.headers["cache-control"]).toContain("no-store");
    expect(reply.json()).toEqual({ code: "UNAUTHORIZED" });
  }
  await app.close();
});

it("derives the principal per request and overrides route caching", async () => {
  const app = server();
  for (const user of [alice, bob]) {
    const reply = await app.inject({
      url: "/v1/session",
      headers: { authorization: basic(user), "x-owner-id": "forged" },
    });
    expect(reply.json()).toEqual({ tenantId: user.tenantId, ownerId: user.ownerId });
    expect(reply.headers["cache-control"]).toContain("no-store");
    expect(reply.headers["cache-control"]).toContain("no-transform");
  }
  await app.close();
});

it.each([users, ""])("checks the browser origin on writes in both modes", async (raw) => {
  vi.stubEnv("NAVI_USERS", raw);
  const app = server();
  const send = (headers: Record<string, string>) =>
    app.inject({
      method: "POST",
      url: "/v1/session",
      headers: { authorization: basic(), host: "localhost:4173", ...headers },
    });
  expect((await send({})).statusCode).toBe(200);
  expect((await send({ origin: "http://localhost:4173" })).statusCode).toBe(200);
  for (const origin of ["http://localhost:4174", "https://localhost:4173", "null"])
    expect((await send({ origin })).statusCode).toBe(403);
  for (const site of ["same-site", "cross-site"])
    expect((await send({ "sec-fetch-site": site })).statusCode).toBe(403);
  await app.close();
});

it("rejects malformed or ambiguous identities without exposing credentials", () => {
  for (const raw of [
    alice.password,
    "[]",
    " ",
    JSON.stringify([alice, { ...bob, username: alice.username }]),
    JSON.stringify([alice, { ...bob, tenantId: alice.tenantId }]),
    ...[
      { username: "bad:name" },
      { tenantId: "local" },
      { ownerId: "a".repeat(65) },
      { password: "short" },
    ].map((fields) => JSON.stringify([{ ...alice, ...fields }])),
  ]) {
    vi.stubEnv("NAVI_USERS", raw);
    expect(server).toThrow(/^Invalid NAVI_USERS configuration$/);
  }
});

it("requires an explicit service token for authenticated mode", () => {
  for (const token of [undefined, "", "local-demo", "short", " ".repeat(20)]) {
    vi.stubEnv("AGENT_TOKEN", token);
    expect(server).toThrow(/AGENT_TOKEN/);
  }
});

it("defaults to local only for a missing file and refuses unreadable configuration", async () => {
  vi.stubEnv("NAVI_USERS", undefined);
  vi.mocked(readFileSync).mockImplementationOnce(() => {
    throw Object.assign(new Error(), { code: "ENOENT" });
  });
  const app = server();
  expect((await app.inject("/v1/session")).json()).toEqual(localPrincipal);
  await app.close();
  vi.mocked(readFileSync).mockImplementationOnce(() => {
    throw Object.assign(new Error(alice.password), { code: "EACCES" });
  });
  expect(server).toThrow(/^Cannot read NAVI_USERS from .env$/);
});

it("checks scheduled owners against the same startup snapshot as HTTP", async () => {
  const provider = createLocalIdentity();
  vi.stubEnv("NAVI_USERS", "");
  expect(await provider.authenticate(basic())).toEqual({ tenantId: "team", ownerId: "A" });
  expect(provider.isEnabled(alice)).toBe(true);
  expect(provider.isEnabled(bob)).toBe(true);
  expect(provider.isEnabled({ tenantId: "third", ownerId: "A" })).toBe(false);
  expect(provider.isEnabled(localPrincipal)).toBe(false);
  const restarted = createLocalIdentity();
  expect(restarted.isEnabled(alice)).toBe(false);
  expect(restarted.isEnabled(localPrincipal)).toBe(true);
});

it("accepts a replacement provider, exposes only the principal and fails closed", async () => {
  const isEnabled = vi.fn(() => true);
  const authenticate = vi.fn(async (header: string | undefined) => {
    if (header === "Bearer valid") return { tenantId: "team", ownerId: "A", department: "private" };
    return undefined;
  });
  const app = server({ authenticate, isEnabled, challenge: "Bearer" });
  try {
    const request = () =>
      app.inject({ url: "/v1/session", headers: { authorization: "Bearer valid" } });
    const denied = await app.inject({ url: "/v1/session" });
    expect(denied.statusCode).toBe(401);
    expect(denied.headers["www-authenticate"]).toBe("Bearer");
    expect((await request()).json()).toEqual({ tenantId: "team", ownerId: "A" });
    isEnabled.mockReturnValueOnce(false);
    expect((await request()).statusCode).toBe(401);
    authenticate.mockRejectedValueOnce(new Error("private upstream details"));
    const unavailable = await request();
    expect(unavailable.statusCode).toBe(503);
    expect(unavailable.json()).toEqual({ code: "IDENTITY_UNAVAILABLE" });
  } finally {
    await app.close();
  }
});

it("reuses parsed accounts until rotation and fails closed on damage or removal", async ({
  onTestFinished,
}) => {
  const dir = mkdtempSync(join(tmpdir(), "identity-"));
  onTestFinished(() => rmSync(dir, { recursive: true }));
  const file = join(dir, "users.json");
  vi.stubEnv("NAVI_USERS_FILE", file);
  expect(server).toThrow("Invalid NAVI_USERS_FILE configuration");
  vi.stubEnv("NAVI_USERS", "");
  const fs = await vi.importActual<typeof import("node:fs")>("node:fs");
  vi.mocked(readFileSync).mockImplementation(fs.readFileSync);
  const first = { ...alice, manageRuntimes: true };
  writeFileSync(file, JSON.stringify([first]));
  const provider = createLocalIdentity();
  for (let i = 0; i < 100; i++) expect(provider.isEnabled(alice)).toBe(true);
  expect(provider.canManageRuntimes?.(alice)).toBe(true);
  expect(readFileSync).toHaveBeenCalledTimes(1);
  const replacement = { ...first, password: bob.password };
  writeFileSync(`${file}.new`, JSON.stringify([replacement]));
  renameSync(`${file}.new`, file);
  expect(await provider.authenticate(basic())).toBeUndefined();
  expect(await provider.authenticate(basic(replacement))).toEqual({
    tenantId: "team",
    ownerId: "A",
  });
  expect(readFileSync).toHaveBeenCalledTimes(2);
  writeFileSync(file, JSON.stringify([{ ...first, disabled: true }]));
  expect(provider.isEnabled(alice)).toBe(false);
  expect(provider.canManageRuntimes?.(alice)).toBe(false);
  expect(await provider.authenticate(basic())).toBeUndefined();
  writeFileSync(file, alice.password);
  expect(() => provider.isEnabled(alice)).toThrow(/^Invalid NAVI_USERS configuration$/);
  expect(server).toThrow(/^Invalid NAVI_USERS configuration$/);
  writeFileSync(file, users);
  expect(provider.isEnabled(alice)).toBe(true);
  rmSync(file);
  expect(() => provider.isEnabled(alice)).toThrow(/^Invalid NAVI_USERS configuration$/);
});
