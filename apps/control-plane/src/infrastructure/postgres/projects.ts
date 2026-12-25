import {
  artifactRef,
  fileInfo,
  type Identity,
  type ProjectDecision,
  type ProjectEdit,
  projectHistory,
  type ReviewState,
  webProject,
} from "@navi/protocol/public";
import { sql } from "drizzle-orm";
import { db, type Transaction } from "./database.ts";
import { insertFiles, persistFiles, prepareFile } from "./files.ts";
import { visible } from "./guards.ts";

// Resolve the immutable original from the session, never from client-supplied file IDs.
// Each manual revision stores a manifest, sharing untouched file data with earlier versions.
export function projectVersions(
  actor: Identity,
  sessionId: string,
  fileId: string,
  edit?: ProjectEdit,
) {
  return db.transaction(async (tx) => {
    const chain = await projectChain(tx, actor, sessionId, fileId, !!edit);
    if (!chain) return null;
    return edit ? writeProject(tx, chain, edit) : chain.history;
  });
}

export async function projectChain(
  tx: Transaction,
  actor: Identity,
  sessionId: string,
  fileId: string,
  lock = false,
) {
  const [original] = await tx.execute(sql`SELECT r.files,r.id FROM sessions s
      JOIN runs r ON r."sessionId"=s.id JOIN run_files f ON f.run_id=r.id
      WHERE NOT (coalesce(r.artifact,'{}'::jsonb) ? 'projectVersion') AND ${visible(actor)} AND s.id=${sessionId} AND f.id=${fileId} AND r.status='SUCCEEDED'
      ${lock ? sql`FOR UPDATE OF s` : sql``}`);
  if (!original) return null;
  const source = webProject(fileInfo.array().parse(original.files), sessionId);
  if (source?.file.id !== fileId) return null;
  const revisions = await tx.execute(
    sql`SELECT files FROM project_revisions WHERE original=${fileId} ORDER BY version`,
  );
  const history = projectHistory.parse([source.project, ...revisions.map((r) => r.files)]);
  return { sessionId, history, entry: source.file.name, runId: String(original.id), fileId };
}

async function writeProject(
  tx: Transaction,
  { sessionId, history, runId, fileId }: NonNullable<Awaited<ReturnType<typeof projectChain>>>,
  edit: ProjectEdit,
) {
  const head = history[history.length - 1];
  const changes = new Map(edit.files.map((f) => [f.name, f.content]));
  if ([...changes.keys()].some((name) => !head.some((f) => f.name === name)))
    return "invalid" as const;
  const updates = edit.files
    .map((f) => prepareFile(f.name, Buffer.from(f.content), "output"))
    .filter(({ info }) => head.find((f) => f.name === info.name)?.sha256 !== info.sha256);
  if (!updates.length) return history;
  if (edit.baseVersion !== history.length) return "conflict" as const;
  const next = head.map((file) => updates.find((u) => u.info.name === file.name)?.info ?? file);
  await persistFiles(sessionId, updates);
  await insertFiles(tx, runId, updates);
  await tx.execute(sql`INSERT INTO project_revisions(original,version,files)
      VALUES (${fileId},${history.length + 1},${JSON.stringify(next)}::jsonb)`);
  return [...history, next];
}

export function reviewProject(
  actor: Identity,
  id: string,
  decision?: ProjectDecision,
): Promise<ReviewState | "conflict" | "invalid" | null> {
  return db.transaction(async (tx) => {
    const [proposal] =
      await tx.execute(sql`SELECT r.artifact,r.files,s.id FROM runs r JOIN sessions s ON s.id=r."sessionId"
    WHERE r.id=${id} AND ${visible(actor)} AND r.status='SUCCEEDED' AND r.artifact ? 'projectVersion'
    ${decision ? sql`FOR UPDATE OF s` : sql``}`);
    if (!proposal) return null;
    const ref = artifactRef.parse(proposal.artifact);
    const outputs = fileInfo
      .array()
      .parse(proposal.files)
      .filter((f) => f.kind === "output");
    if (!ref.projectVersion || !outputs.length) return null;
    const [row] = await tx.execute(sql`SELECT version FROM project_reviews WHERE run_id=${id}`);
    if (row)
      return row.version == null
        ? ({ status: "rejected" } as const)
        : ({ status: "applied", version: Number(row.version) } as const);
    if (!decision) return { status: "pending" } as const;
    let version: number | null = null;
    if (decision.action === "apply") {
      if (decision.files.some((f) => !outputs.some((out) => out.name === f.name)))
        return "invalid" as const;
      const chain = await projectChain(tx, actor, String(proposal.id), ref.fileId);
      if (!chain || chain.history.length !== ref.projectVersion) return "conflict" as const;
      const next = await writeProject(tx, chain, {
        baseVersion: ref.projectVersion,
        files: decision.files,
      });
      if (!Array.isArray(next)) return next;
      if (next.length === ref.projectVersion) return "invalid" as const;
      version = next.length;
    }
    await tx.execute(sql`INSERT INTO project_reviews(run_id,version) VALUES (${id},${version})`);
    return version === null
      ? ({ status: "rejected" } as const)
      : ({ status: "applied", version } as const);
  });
}
