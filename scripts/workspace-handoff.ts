import { createHash } from "node:crypto";
import type postgres from "postgres";
import { type E2BConfig, storageScope } from "../apps/agent-server/src/sandbox/config.ts";

export function fingerprint(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

// The receipt is local to the acceptance database. No provider key, endpoint,
// machine name, or raw sandbox identifier is passed between operators.
export function handoffRef(config: E2BConfig, marker: string, storageId?: string) {
  const scope = storageScope(config, storageId);
  if (!scope || !config.agenticFS) throw Error("Missing storage authority");
  const resource =
    "volume" in config.agenticFS ? config.agenticFS.volume : config.agenticFS.accessPoint;
  return fingerprint(
    JSON.stringify([
      "handoff-v1",
      marker,
      scope,
      resource,
      config.template,
      config.environment?.digest,
      config.allowInternet,
      config.allowedDomains,
    ]),
  );
}
export async function publishHandoff(
  sql: postgres.Sql,
  marker: string,
  ref: string,
  host: string,
  instance: string,
  sessionId: string,
) {
  await sql`CREATE TABLE IF NOT EXISTS navi_test_handoffs (
 marker uuid PRIMARY KEY,session_id uuid NOT NULL, ref text NOT NULL, host text NOT NULL, instance text NOT NULL, claimed boolean NOT NULL DEFAULT false)`;
  await sql`INSERT INTO navi_test_handoffs(marker,ref,host,instance,session_id)
 VALUES (${marker},${ref},${fingerprint(host)},${fingerprint(instance)},${sessionId})`;
}
export async function claimHandoff(
  sql: postgres.Sql,
  marker: string,
  ref: string,
  host: string,
  sessionId: string,
) {
  const [row] = await sql<{ instance: string }[]>`UPDATE navi_test_handoffs SET claimed=true
 WHERE marker=${marker} AND ref=${ref} AND session_id=${sessionId} AND host<>${fingerprint(host)} AND NOT claimed RETURNING instance`;
  return row?.instance;
}

export function verifyGit(
  root: string,
  write: boolean,
  marker: string,
  git: { repo: string; branch: string; baseCommit: string },
) {
  const modify = write
    ? `printf '%s' '${marker}' >>README
printf '%s' '${marker}' >navi-untracked`
    : "";
  return `set -eu
cd '${root}/repo'
${modify}
test "$(git symbolic-ref --short HEAD)" = '${git.branch}'
test "$(git rev-parse HEAD)" = '${git.baseCommit}'
test "$(git remote get-url origin)" = '${git.repo}'
test "$(git status --porcelain)" = " M README
?? navi-untracked"
printf '%s' '${marker}' | cmp navi-untracked -
(git show HEAD:README; printf '%s' '${marker}') | cmp README -
`;
}
