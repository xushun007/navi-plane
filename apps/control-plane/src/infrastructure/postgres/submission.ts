import {
  type ArtifactRef,
  type Identity,
  run,
  session,
  submissionReceipt,
  type Target,
  type Upload,
} from "@navi/protocol/public";
import { sql } from "drizzle-orm";
import { sameSubmission } from "../../domain/submission.ts";
import { db } from "./database.ts";
import { insertFiles, persistFiles, prepareFile } from "./files.ts";
import { visible } from "./guards.ts";
import { htmlHistory } from "./html.ts";
import { projectChain } from "./projects.ts";

export async function receipt(actor: Identity, key: string, sessionId?: string) {
  const scope = sessionId ? sql`s.id=${sessionId}` : sql`s.creation_key=${key}`;
  const [row] =
    await db.execute(sql`SELECT r.id,r."sessionId",s.target FROM runs r JOIN sessions s ON s.id=r."sessionId"
 WHERE ${visible(actor)} AND ${scope} AND r.request_key=${key}`);
  return row
    ? { data: submissionReceipt.parse(row), target: session.shape.target.parse(row.target) }
    : null;
}

export const submit = (
  actor: Identity,
  destination: string | Target,
  text: string,
  key: string,
  files: Upload[] = [],
  continueFrom?: string,
  artifact?: ArtifactRef,
) =>
  db.transaction(async (tx) => {
    let id: string;
    let managingSandbox = false;
    let hasWriter = false;
    if (typeof destination === "string") {
      id = destination;
      const [parent] = await tx.execute(
        sql`SELECT id,sandbox_writer,sandbox_until>clock_timestamp() AS reserved FROM sessions s WHERE id=${id} AND ${visible(actor)} FOR UPDATE`,
      );
      if (!parent) return null;
      managingSandbox = !!parent.reserved;
      hasWriter = !!parent.sandbox_writer;
    } else {
      // The unique key serializes concurrent first messages across control planes.
      const [row] =
        await tx.execute(sql`INSERT INTO sessions(tenant_id,owner_id,title,target,creation_key)
        VALUES (${actor.tenantId},${actor.ownerId},'新会话',${destination ? JSON.stringify(destination) : null}::jsonb,${key})
        ON CONFLICT (tenant_id,owner_id,creation_key) DO UPDATE SET creation_key=excluded.creation_key RETURNING *`);
      const parent = session.parse(row);
      if (parent.target?.ref !== destination?.ref) return "KEY_CONFLICT" as const;
      id = parent.id;
    }
    const [existing] = await tx.execute(
      sql`SELECT * FROM runs WHERE "sessionId"=${id} AND request_key=${key}`,
    );
    const inputs = files.map((file) =>
      prepareFile(file.name, Buffer.from(file.data, "base64"), "input"),
    );
    const metadata = inputs.map((file) => file.info);
    if (existing) {
      const data = run.parse(existing);
      if (!sameSubmission(data, text, metadata, artifact)) return "KEY_CONFLICT" as const;
      return { data };
    }
    if (managingSandbox) return "SESSION_BUSY" as const;
    if (hasWriter) {
      const [active] = await tx.execute(
        sql`SELECT FROM runs WHERE "sessionId"=${id} AND status='RUNNING'`,
      );
      return active ? ("SESSION_BUSY" as const) : ("SANDBOX_UNCONFIRMED" as const);
    }
    // The session lock serializes new prompts. A replay above must still return
    // its original receipt even though the accepted continuation is now newer.
    if (continueFrom) {
      const [last] = await tx.execute(
        sql`SELECT id,status FROM runs WHERE "sessionId"=${id} ORDER BY started DESC,id DESC LIMIT 1`,
      );
      if (last?.id !== continueFrom || last.status !== "INTERRUPTED")
        return "STALE_CONTINUATION" as const;
    }
    if (artifact?.projectVersion) {
      const chain = await projectChain(tx, actor, id, artifact.fileId);
      if (!chain) return null;
      const { history, entry } = chain;
      if (
        history.length !== artifact.projectVersion ||
        history.at(-1)?.find((f) => f.name === entry)?.id !== artifact.baseId
      )
        return "STALE_VERSION" as const;
    } else if (artifact) {
      const chain = await htmlHistory(tx, actor, id, artifact.fileId, true);
      if (!chain) return null;
      if (chain.files.at(-1)?.id !== artifact.baseId) return "STALE_VERSION" as const;
    }
    const [created] = await tx.execute(
      sql`INSERT INTO runs("sessionId",request_key,text,files,artifact) VALUES (${id},${key},${text},${JSON.stringify(metadata)}::jsonb,${artifact ? JSON.stringify(artifact) : null}::jsonb) ON CONFLICT DO NOTHING RETURNING *`,
    );
    if (!created) return "SESSION_BUSY" as const;
    const data = run.parse(created);
    await persistFiles(id, inputs);
    await insertFiles(tx, data.id, inputs);
    await tx.execute(
      sql`UPDATE sessions SET updated=now(), title=CASE WHEN title='新会话' THEN left(${text},32) ELSE title END WHERE id=${id}`,
    );
    return { data };
  });
