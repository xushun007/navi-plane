import { globSync, readFileSync } from "node:fs";
import { dirname, relative, resolve, sep } from "node:path";
import { expect, it } from "vitest";
import * as events from "../../packages/protocol/src/events.ts";
import * as legacy from "../../packages/protocol/src/index.ts";
import * as internal from "../../packages/protocol/src/internal.ts";
import * as api from "../../packages/protocol/src/public.ts";

it("keeps execution schemas out of the browser API and preserves existing protocol exports", () => {
  expect(legacy).toMatchObject({ ...api, ...events, ...internal });
  for (const name of Object.keys(internal)) {
    expect(api).not.toHaveProperty(name);
    expect(events).not.toHaveProperty(name);
  }
});

it("keeps workspace imports local and the web client on public protocol entry points", () => {
  const violations: string[] = [];
  for (const root of ["apps/web", "apps/control-plane", "apps/agent-server", "packages/protocol"]) {
    const files = globSync(`${root}/src/**/*.{ts,tsx}`);
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const source = readFileSync(file, "utf8");
      for (const match of source.matchAll(/(?:\bfrom\s+|\bimport\s*\(?\s*)["']([^"']+)["']/g)) {
        const specifier = match[1];
        if (specifier.startsWith(".")) {
          const path = resolve(dirname(file), specifier);
          if (relative(root, path).startsWith("..")) violations.push(`${file} → ${specifier}`);
        } else if (/^navi-(enterprise|sdlc)(\/|$)/.test(specifier)) {
          violations.push(`${file} → ${specifier}`);
        } else if (specifier.startsWith("@navi/")) {
          const allowed = ["@navi/protocol/public", "@navi/protocol/events"];
          if (root === "apps/control-plane" || root === "apps/agent-server") {
            allowed.push("@navi/protocol/internal", "@navi/protocol/logging");
          }
          if (root === "packages/protocol" || !allowed.includes(specifier))
            violations.push(`${file} → ${specifier}`);
        }
      }
    }
  }
  expect(violations).toEqual([]);
});

it("keeps scheduling independent, HTTP out of persistence and SQL out of routes", () => {
  const root = resolve("apps/control-plane/src");
  const violations: string[] = [];
  for (const file of globSync("**/*.ts", { cwd: root })) {
    if (file.endsWith(".test.ts")) continue;
    const source = readFileSync(resolve(root, file), "utf8");
    const layer = file.split(sep)[0];
    if (resolve(root, file) !== resolve(root, "identity/local.ts") && source.includes("NAVI_USERS"))
      violations.push(file);
    for (const [, spec] of source.matchAll(
      /(?:\bfrom\s+|\bimport\s*(?:\(\s*)?)["']([^"']+)["']/g,
    )) {
      const local = spec.startsWith(".");
      const dep = local ? relative(root, resolve(root, dirname(file), spec)).split(sep)[0] : spec;
      if (
        (layer === "identity" && local && dep !== "identity" && dep !== "domain") ||
        (layer !== "identity" &&
          local &&
          resolve(root, dirname(file), spec) === resolve(root, "identity/local.ts")) ||
        (layer === "domain" &&
          (local
            ? dep !== "domain"
            : !spec.startsWith("@navi/protocol/") && !["node:crypto", "zod"].includes(spec))) ||
        (layer !== "infrastructure" && file !== "storage.ts" && dep === "infrastructure") ||
        (layer === "infrastructure" && local && !["infrastructure", "domain"].includes(dep)) ||
        (layer === "modules" && dep === "http") ||
        (layer !== "infrastructure" && /^(postgres|drizzle-orm)(\/|$)/.test(spec))
      )
        violations.push(`${file} → ${spec}`);
    }
  }
  expect(violations).toEqual([]);
});

it("keeps concrete harnesses behind the server registry", () => {
  const runner = readFileSync("apps/agent-server/src/execution/runner.ts", "utf8");
  expect(runner).not.toMatch(/@anthropic-ai|harness\/(claude|fake)\/|bootstrap\/config/);
});

it("keeps the storage adapter independent of the public entry point", () => {
  const entry = readFileSync("apps/control-plane/src/storage.ts", "utf8");
  expect(entry).not.toMatch(/export \*|\b(db|client|visible|owned|writable|Transaction)\b/);
});

it("keeps tool definitions and MCP discovery independent of Claude registration", () => {
  const root = "apps/agent-server/src";
  const files = globSync(`${root}/{tools,capabilities}/**/*.ts`);
  expect(files.length).toBeGreaterThan(0);
  for (const file of files) {
    expect(readFileSync(file, "utf8"), file).not.toMatch(
      /@anthropic-ai\/claude-agent-sdk|claudecode\/toolUseId|mcp__|from ["'][^"']*harness\//,
    );
  }
});

it("keeps bound sandbox operations independent of the E2B adapter", () => {
  for (const name of ["access", "preview", "services", "volume-files", "volume-import"]) {
    const source = readFileSync(`apps/agent-server/src/sandbox/${name}.ts`, "utf8");
    expect(source, name).not.toMatch(/E2BConfig|["'](?:\.\/)?e2b(?:\.ts)?["']/);
  }
});
