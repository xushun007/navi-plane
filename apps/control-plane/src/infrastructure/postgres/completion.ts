import type { Publication } from "@navi/protocol/internal";
import type { Artifact, FileInfo } from "@navi/protocol/public";
import { artifactRef, type Usage } from "@navi/protocol/public";
import { sql } from "drizzle-orm";
import { htmlHistory, projectChain } from "./artifact-queries.ts";
import { db } from "./database.ts";
import { insertFiles, persistFiles, prepareFile } from "./files.ts";
import { type Lease, owned, writable } from "./guards.ts";
import { insertRevision } from "./html.ts";

const now = sql`extract(epoch from clock_timestamp())*1000`;

export async function succeed(
  lease: Lease,
  publication: Publication | null,
  usage?: Usage,
  artifacts: Artifact[] = [],
) {
  const outputs = artifacts.map((file) =>
    prepareFile(file.name, Buffer.from(file.content), "output"),
  );
  return db.transaction(async (tx) => {
    // Use the same session -> original file lock order as submission.
    const [bound] = await tx.execute(sql`SELECT r.artifact,s.id,s.tenant_id,s.owner_id FROM
      (SELECT "sessionId",artifact FROM runs WHERE ${owned(lease)}) r
      JOIN sessions s ON s.id=r."sessionId" FOR UPDATE OF s`);
    let revision: { original: string; version: number; file: FileInfo } | undefined;
    if (!bound) return false;
    if (bound.artifact != null) {
      const { fileId, baseId, projectVersion } = artifactRef.parse(bound.artifact);
      const actor = { tenantId: String(bound.tenant_id), ownerId: String(bound.owner_id) };
      if (projectVersion) {
        const chain = await projectChain(tx, actor, String(bound.id), fileId);
        const base = chain?.history[projectVersion - 1];
        const names = outputs.map((o) => o.info.name);
        if (
          !base ||
          new Set(names).size !== names.length ||
          names.some((name) => !base.some((f) => f.name === name))
        )
          throw new Error("Invalid project proposal");
      } else {
        const chain = await htmlHistory(tx, actor, String(bound.id), fileId, true);
        if (!chain || chain.files.at(-1)?.id !== baseId) throw new Error("Stale HTML version");
        const matches = outputs.filter(({ info }) => info.name === chain.files[0].name);
        if (matches.length > 1) throw new Error("Duplicate HTML revision");
        if (matches.length) {
          const file = matches[0].info;
          file.originalId = fileId;
          revision = { original: fileId, version: chain.files.length + 1, file };
        }
      }
    }
    // Recheck the lease after file I/O. Only committed metadata exposes a file.
    await persistFiles(String(bound.id), outputs);
    const [completed] = await tx.execute(
      sql`UPDATE runs SET status='SUCCEEDED',files=files || ${JSON.stringify(outputs.map((output) => output.info))}::jsonb,usage=${usage ? JSON.stringify(usage) : null}::jsonb,finished=${now},sequence=sequence+1 WHERE ${writable(lease)} RETURNING "sessionId"`,
    );
    if (completed) await insertFiles(tx, lease.id, outputs);
    if (completed && revision)
      await insertRevision(tx, revision.original, revision.version, revision.file);
    if (completed && publication) {
      await tx.execute(
        sql`UPDATE sessions SET transcript_version=NULL,workspace_version=${publication.workspaceVersion},
        harness_state=${publication.harnessState ? JSON.stringify(publication.harnessState) : null}::jsonb,
        work_checkpoint=CASE WHEN target->'cloud'->>'workRoot'='volume' THEN work_checkpoint END,sandbox_writer=NULL WHERE id=${completed.sessionId}`,
      );
      // The unique active Run and transaction fence publication together.
      if (publication.harnessState)
        await tx.execute(sql`UPDATE runs SET context_handled=true
        WHERE "sessionId"=${completed.sessionId} AND status IN ('INTERRUPTED','FAILED','CANCELLED')
        AND NOT context_handled`);
    }
    return Boolean(completed);
  });
}
