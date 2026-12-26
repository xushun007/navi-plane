import { randomUUID } from "node:crypto";
import type { ArtifactRef, HttpEvent, Identity as Principal, Upload } from "@navi/protocol/public";
import { type Run, run, session, submissionReceipt, type Target } from "@navi/protocol/public";
import { sql } from "drizzle-orm";
import { sameSubmission } from "../../domain/submission.ts";
import { htmlHistory, projectChain } from "./artifact-queries.ts";
import { db, type Transaction } from "./database.ts";
import { insertFiles, persistFiles, prepareFile } from "./files.ts";
import { visible } from "./guards.ts";
import { snapshotSkills } from "./skills.ts";

export const createSession = async (actor: Principal, target: Target) =>
  session.parse(
    (
      await db.execute(
        sql`INSERT INTO sessions(tenant_id,owner_id,title,target,personal_skills) VALUES (${actor.tenantId},${actor.ownerId},'新会话',${target ? JSON.stringify(target) : null}::jsonb,${snapshotSkills(actor, target)}) RETURNING *, personal_skills AS "personalSkills"`,
      )
    )[0],
  );

export function submit(
  actor: Principal,
  destination: string | Target,
  text: string,
  key: string,
  files: Upload[] = [],
  continueFrom?: string,
  artifact?: ArtifactRef,
) {
  return db.transaction((tx) =>
    admit(tx, actor, destination, { text, key, files, continueFrom, artifact }),
  );
}

export function submitEvent(actor: Principal, input: HttpEvent, target: Target | undefined) {
  return db.transaction(async (tx) => {
    const origin = { source: input.source, eventId: input.eventId };
    const owner = JSON.stringify([actor.tenantId, actor.ownerId]);
    // Serialize identical deliveries before allocating a Session. Hash collisions
    // only serialize unrelated requests. The unique index uses the full identity.
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${JSON.stringify([owner, origin])}, 0))`,
    );
    const [prior] = await tx.execute(sql`SELECT r.id,r."sessionId",r.text,s.target->>'ref' AS ref,
        s.creation_key IS NOT DISTINCT FROM r.request_key AS initial
      FROM runs r JOIN sessions s ON s.id=r."sessionId"
      WHERE r.event_owner=${owner}::jsonb AND r.origin=${JSON.stringify(origin)}::jsonb AND ${visible(actor)}`);
    if (prior) {
      const matches =
        "sessionId" in input
          ? !prior.initial && prior.sessionId === input.sessionId
          : prior.initial && prior.ref === input.ref;
      if (!matches || prior.text !== input.text) return "KEY_CONFLICT" as const;
      return { data: submissionReceipt.parse(prior) };
    }
    const destination = "sessionId" in input ? input.sessionId : target;
    if (destination === undefined || ("ref" in input && (target?.ref ?? null) !== input.ref))
      return "UNAVAILABLE" as const;
    return admit(tx, actor, destination, {
      text: input.text,
      key: randomUUID(),
      files: [],
      origin,
    });
  });
}

type Submission = {
  text: string;
  key: string;
  files: Upload[];
  continueFrom?: string;
  artifact?: ArtifactRef;
  origin?: Run["origin"];
};
async function admit(
  tx: Transaction,
  actor: Principal,
  destination: string | Target,
  { text, key, files, continueFrom, artifact, origin }: Submission,
) {
  let id: string;
  let managingSandbox = false;
  let hasWriter = false;
  if (typeof destination === "string") {
    id = destination;
    const [parent] = await tx.execute(
      sql`SELECT id,sandbox_writer,sandbox->'pending' AS pending,sandbox_until>clock_timestamp() AS reserved FROM sessions s WHERE id=${id} AND ${visible(actor)} FOR UPDATE`,
    );
    if (!parent) return null;
    managingSandbox = !!parent.reserved;
    hasWriter = !!parent.sandbox_writer || !!parent.pending;
  } else {
    // The unique key serializes concurrent first messages across control planes.
    const [row] =
      await tx.execute(sql`INSERT INTO sessions(tenant_id,owner_id,title,target,creation_key,personal_skills)
        VALUES (${actor.tenantId},${actor.ownerId},'新会话',${destination ? JSON.stringify(destination) : null}::jsonb,${key},${snapshotSkills(actor, destination)})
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
    if (!!data.origin !== !!origin || !sameSubmission(data, text, metadata, artifact))
      return "KEY_CONFLICT" as const;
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
    sql`INSERT INTO runs("sessionId",request_key,text,files,artifact,event_owner,origin)
      VALUES (${id},${key},${text},${JSON.stringify(metadata)}::jsonb,${artifact ? JSON.stringify(artifact) : null}::jsonb,
        ${origin ? JSON.stringify([actor.tenantId, actor.ownerId]) : null}::jsonb,${origin ? JSON.stringify(origin) : null}::jsonb)
      ON CONFLICT DO NOTHING RETURNING *`,
  );
  if (!created) return "SESSION_BUSY" as const;
  const data = run.parse(created);
  await persistFiles(id, inputs);
  await insertFiles(tx, data.id, inputs);
  await tx.execute(
    sql`UPDATE sessions SET updated=now(), title=CASE WHEN title='新会话' THEN left(${text},32) ELSE title END WHERE id=${id}`,
  );
  return { data };
}
