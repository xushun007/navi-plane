import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { z } from "zod";

function readLimits() {
  let file: NodeJS.ProcessEnv = {};
  try {
    file = parseEnv(readFileSync(new URL("../../../../../.env", import.meta.url), "utf8"));
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
  }
  const limit = z
    .string()
    .regex(/^\d+$/)
    .transform(Number)
    .pipe(z.number().int().max(2147483647))
    .default(0);
  function read(name: string) {
    return z.object({ [name]: limit }).parse({ [name]: process.env[name] ?? file[name] })[name];
  }
  const ownerTokens = read("RUN_OWNER_DAILY_TOKENS");
  const tenantTokens = read("RUN_TENANT_DAILY_TOKENS");
  const reservation = read("RUN_TOKEN_RESERVATION");
  if ([ownerTokens, tenantTokens].some((cap) => cap && (!reservation || reservation > cap)))
    throw Error("RUN_TOKEN_RESERVATION must be positive and fit every enabled daily token limit");
  return {
    global: read("RUN_GLOBAL_CONCURRENCY"),
    owner: read("RUN_OWNER_CONCURRENCY"),
    ownerTokens,
    tenantTokens,
    reservation,
  };
}
export const limits = readLimits();
