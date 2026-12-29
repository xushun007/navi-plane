import type postgres from "postgres";
import {
  allowsSandboxAction,
  type E2BConfig,
  sandboxScope,
} from "../apps/agent-server/src/sandbox/config.ts";
import { openWorkState } from "../apps/agent-server/src/workspace/workspace.ts";
import type { Publication } from "../packages/protocol/src/internal.ts";
import { messagesFixture } from "../tests/fixtures/messages.ts";
import { fingerprint } from "./workspace-handoff.ts";

// A checkpoint has no volume authority. Even an explicit SANDBOX_STORAGE_ID
// must never enable a different credential to consume this receipt.
export function checkpointBinding(config: E2BConfig, marker: string) {
  if (config.agenticFS) throw Error("Expected checkpoint storage");
  const policy = fingerprint(
    JSON.stringify([
      "checkpoint-v1",
      marker,
      config.apiUrl,
      config.domain,
      config.template,
      config.environment?.digest,
      config.allowInternet,
      config.allowedDomains,
    ]),
  );
  const scope = sandboxScope(config);
  return { policy, scope, ref: fingerprint(JSON.stringify([policy, scope])) };
}

export async function checkpointMatches(sessionId: string, workCheckpoint: string, marker: string) {
  const state = await openWorkState({
    sessionId,
    workspaceVersion: null,
    workCheckpoint,
    action: "list",
  }).catch(() => undefined);
  const files = state?.state.files.filter(([name]) => name === "/work/proof.txt");
  return files?.length === 1 && files[0][1] === Buffer.from(marker).toString("base64");
}

type Binding = ReturnType<typeof checkpointBinding>;
type Receipt = {
  marker: string;
  sessionId: string;
  host: string;
  checkpoint: string;
  binding: Binding;
};

export async function publishCheckpoint(
  sql: postgres.Sql,
  receipt: Receipt,
  instance: string,
  sdk: Publication,
) {
  if (sdk.harnessState?.format !== "claude-v1") throw Error("Missing SDK state");
  const { marker, sessionId, host, checkpoint, binding } = receipt;
  await sql`CREATE TABLE IF NOT EXISTS navi_test_checkpoint_handoffs (
    marker uuid PRIMARY KEY, session_id uuid NOT NULL, source_host text NOT NULL, instance text NOT NULL,
    checkpoint uuid NOT NULL, owner_scope text NOT NULL, policy text NOT NULL, ref text NOT NULL, snapshot uuid NOT NULL, transcript uuid NOT NULL, claimed_by text)`;
  await sql`INSERT INTO navi_test_checkpoint_handoffs(marker,session_id,source_host,instance,checkpoint,owner_scope,policy,ref,snapshot,transcript)
    VALUES (${marker},${sessionId},${fingerprint(host)},${fingerprint(instance)},${checkpoint},
    ${binding.scope},${binding.policy},${binding.ref},${sdk.workspaceVersion},${sdk.harnessState.ref})`;
}

export async function claimCheckpoint(
  sql: postgres.Sql | postgres.TransactionSql,
  receipt: Receipt,
) {
  const { marker, sessionId, host, checkpoint, binding } = receipt;
  const [row] = await sql<
    { instance: string; snapshot: string; transcript: string }[]
  >`UPDATE navi_test_checkpoint_handoffs
    SET claimed_by=${fingerprint(host)}
    WHERE marker=${marker} AND session_id=${sessionId} AND checkpoint=${checkpoint}
    AND owner_scope=${binding.scope} AND policy=${binding.policy} AND ref=${binding.ref} AND source_host<>${fingerprint(host)} AND claimed_by IS NULL
    RETURNING instance,snapshot,transcript`;
  if (!row) return;
  return {
    instance: row.instance,
    sdk: {
      workspaceVersion: row.snapshot,
      harnessState: { format: "claude-v1" as const, ref: row.transcript },
    },
  };
}

// Require an otherwise compatible *pending* receipt, so a wrong endpoint,
// changed template or a completed handoff cannot be reported as proof.
export async function isForeignCheckpoint(
  sql: postgres.Sql,
  marker: string,
  binding: Binding,
  host: string,
) {
  return sql.begin(async (tx) => {
    const [row] = await tx<
      { session_id: string; checkpoint: string; owner_scope: string }[]
    >`SELECT session_id,checkpoint,owner_scope FROM navi_test_checkpoint_handoffs WHERE marker=${marker}
      AND policy=${binding.policy} AND ref<>${binding.ref} AND source_host<>${fingerprint(host)} AND claimed_by IS NULL FOR UPDATE`;
    if (!row) return false;
    for (const action of ["inspect", "pause", "resume", "destroy"] as const) {
      if (allowsSandboxAction(binding.scope, { action, sandboxScope: row.owner_scope }))
        throw Error("Foreign lifecycle management admitted");
    }
    // Exercise the exact claim path. Roll back if it unexpectedly succeeds.
    if (
      await claimCheckpoint(tx, {
        marker,
        host,
        sessionId: row.session_id,
        checkpoint: row.checkpoint,
        binding,
      })
    )
      throw Error("Foreign credential admitted");
    return true;
  });
}

// The installed SDK must recover its native transcript. A loopback-only
// Messages fixture inspects the actual request without a paid model call.
export async function proveTranscript(sessionId: string, marker: string, previous?: Publication) {
  const { claude } = await import("../apps/agent-server/src/harness/claude/claude.ts");
  const { server, requests } = messagesFixture();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60000);
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    if (!address || typeof address === "string") throw Error("Missing local endpoint");
    const model = "deepseek-flash";
    const challenge = `remember-${marker}`;
    const text = previous ? "recover prior message" : challenge;
    let publication: Publication | null = null;
    let resumed = false;
    for await (const event of claude(
      {
        sessionId,
        text,
        ...(previous ?? { workspaceVersion: null, harnessState: null }),
        target: { model, ref: fingerprint(marker) },
      },
      controller,
      { model, key: "fixture-only", baseURL: `http://127.0.0.1:${address.port}` },
    )) {
      if (event.type === "context" && event.context.source === "sdk") resumed = true;
      if (event.type === "done") publication = event.publication;
    }
    if (
      !publication?.harnessState ||
      !requests.some(
        (body) =>
          body.includes(challenge) &&
          body.includes(text) &&
          (!previous || (resumed && body.includes("hello world"))),
      )
    )
      throw Error("SDK proof failed");
    return publication;
  } finally {
    clearTimeout(timer);
    controller.abort();
    server.closeAllConnections();
    server.close();
  }
}
