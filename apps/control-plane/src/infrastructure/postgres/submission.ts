import { randomUUID } from "node:crypto";
import type {
  ArtifactRef,
  HttpEvent,
  Identity as Principal,
  SessionInput,
} from "@navi/protocol/public";
import {
  externalHarness,
  type FileInfo,
  fileInfo,
  type Run,
  run,
  session,
  submissionReceipt,
  type Target,
  totalLimit,
} from "@navi/protocol/public";
import { sql } from "drizzle-orm";
import { canSubmitEvent } from "../../domain/authorization.ts";
import { sameSubmission } from "../../domain/submission.ts";
import { htmlHistory, projectChain } from "./artifact-queries.ts";
import { db, type Transaction } from "./database.ts";
import { insertFiles, persistFiles, prepareFile } from "./files.ts";
import { ownedBy, visible } from "./guards.ts";
import { ownsProject } from "./project-catalog.ts";
import { snapshotSkills } from "./skills.ts";

import { archived, bindCloudSession, inactive } from "./workspace-catalog.ts";
export function submit(
  actor: Principal,
  destination: string | Target,
  text: string,
  key: string,
  files: SessionInput[] = [],
  continueFrom?: string,
  artifact?: ArtifactRef,
  projectId?: string,
) {
  return db.transaction((tx) =>
    admit(tx, actor, destination, { text, key, files, continueFrom, artifact, projectId }),
  );
}

export async function submitEvent(actor: Principal, input: HttpEvent, target: Target | undefined) {
  if (!canSubmitEvent(actor)) return "AUTH_REQUIRED" as const;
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
  projectId?: string;
  text: string;
  key: string;
  files: SessionInput[];
  continueFrom?: string;
  correctionOf?: string;
  // Only a locked task may opt into recovery after failure or explicit stop.
  taskRecovery?: boolean;
  taskRun?: boolean;
  artifact?: ArtifactRef;
  origin?: Run["origin"];
};
export async function admit(
  tx: Transaction,
  actor: Principal,
  destination: string | Target,
  {
    text,
    key,
    files,
    continueFrom,
    correctionOf,
    projectId,
    taskRecovery,
    taskRun,
    artifact,
    origin,
  }: Submission,
) {
  let id: string;
  let managingSandbox = false;
  let hasWriter = false;
  if (typeof destination === "string") {
    id = destination;
    const [parent] = await tx.execute(
      sql`SELECT id,project_id,target->>'harness' AS harness,sandbox_writer,sandbox->'pending' AS pending,sandbox_until>clock_timestamp() AS reserved FROM sessions s WHERE id=${id} AND ${visible(actor)} FOR UPDATE`,
    );
    if (!parent || (projectId && parent.project_id !== projectId)) return null;
    if (!taskRun && parent.harness === externalHarness) return "TASK_ONLY" as const;
    managingSandbox = !!parent.reserved;
    hasWriter = !!parent.sandbox_writer || !!parent.pending;
  } else {
    if (!taskRun && destination?.harness === externalHarness) return "TASK_ONLY" as const;
    if (projectId && !(await ownsProject(tx, actor, projectId))) return null;
    // The unique key serializes concurrent first messages across control planes.
    const [row] =
      await tx.execute(sql`INSERT INTO sessions(tenant_id,owner_id,title,target,creation_key,project_id,personal_skills)
        VALUES (${actor.tenantId},${actor.ownerId},'新会话',${destination ? JSON.stringify(destination) : null}::jsonb,${key},${projectId ?? null},${snapshotSkills(actor, destination)})
        ON CONFLICT (tenant_id,owner_id,creation_key) DO UPDATE SET creation_key=excluded.creation_key RETURNING *`);
    const parent = session.parse(row);
    if (row?.project_id !== (projectId ?? null) || parent.target?.ref !== destination?.ref)
      return "KEY_CONFLICT" as const;
    id = parent.id;
    await bindCloudSession(tx, actor, id, parent.target);
  }
  const [existing] = await tx.execute(
    sql`SELECT * FROM runs WHERE "sessionId"=${id} AND request_key=${key}`,
  );
  const inputs: ReturnType<typeof prepareFile>[] = [];
  const metadata: FileInfo[] = [];
  for (const file of files) {
    if ("fileId" in file) {
      // The locked parent above establishes owner visibility. Only the original
      // upload row may supply metadata, never a client or an output revision.
      if (typeof destination !== "string") return null;
      const [row] = await tx.execute(sql`SELECT item FROM run_files f
        JOIN runs r ON r.id=f.run_id
        CROSS JOIN LATERAL jsonb_array_elements(r.files) item
        WHERE r."sessionId"=${id} AND f.id=${file.fileId}
        AND item->>'id'=f.id::text AND item->>'kind'='input'`);
      if (!row) return null;
      metadata.push(fileInfo.parse(row.item));
    } else {
      const input = prepareFile(file.name, Buffer.from(file.data, "base64"), "input");
      inputs.push(input);
      metadata.push(input.info);
    }
  }
  if (
    new Set(metadata.map((file) => file.name)).size !== metadata.length ||
    metadata.reduce((sum, file) => sum + file.bytes, 0) > totalLimit
  )
    return "INVALID_INPUTS" as const;
  if (existing) {
    const data = run.parse(existing);
    if (!!data.origin !== !!origin || !sameSubmission(data, text, metadata, artifact))
      return "KEY_CONFLICT" as const;
    return { data };
  }
  if (await inactive(tx, id)) return "WORKSPACE_INACTIVE" as const;
  if (await archived(tx, id)) return "WORKSPACE_ARCHIVED" as const;
  if (managingSandbox) return "SESSION_BUSY" as const;
  if (hasWriter) {
    const [active] = await tx.execute(
      sql`SELECT FROM runs WHERE "sessionId"=${id} AND status='RUNNING'`,
    );
    return active ? ("SESSION_BUSY" as const) : ("SANDBOX_UNCONFIRMED" as const);
  }
  // The session lock serializes new prompts. A replay above must still return
  // its original receipt even though the accepted continuation is now newer.
  if (continueFrom || correctionOf) {
    const [last] = await tx.execute(
      sql`SELECT id,status FROM runs WHERE "sessionId"=${id} ORDER BY started DESC,id DESC LIMIT 1`,
    );
    const recoverable =
      last?.status === "INTERRUPTED" ||
      (taskRecovery && (last?.status === "FAILED" || last?.status === "CANCELLED"));
    if (
      last?.id !== (correctionOf ?? continueFrom) ||
      (correctionOf ? last?.status !== "SUCCEEDED" : !recoverable)
    )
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
    sql`INSERT INTO runs("sessionId",request_key,text,files,artifact,event_owner,origin,project_context)
      VALUES (${id},${key},${text},${JSON.stringify(metadata)}::jsonb,${artifact ? JSON.stringify(artifact) : null}::jsonb,
        ${origin ? JSON.stringify([actor.tenantId, actor.ownerId]) : null}::jsonb,${origin ? JSON.stringify(origin) : null}::jsonb,
 (SELECT body FROM projects WHERE id=(SELECT project_id FROM sessions WHERE id=${id}) AND ${ownedBy(actor)}))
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
