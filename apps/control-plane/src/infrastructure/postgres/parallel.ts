import { randomUUID } from "node:crypto";
import { type Identity, parallelPair, target, workspaceGit } from "@navi/protocol/public";
import { sql } from "drizzle-orm";
import { db, type Transaction } from "./database.ts";
import { ownedBy } from "./guards.ts";
import { admit } from "./submission.ts";
import { describeWorkspace } from "./workspace-catalog.ts";

function task(side: "a" | "b") {
  const r = sql.identifier(side);
  return sql`jsonb_build_object('id',${r}.id,'sessionId',${r}."sessionId",'text',${r}.text,
 'status',${r}.status,'answer',left(${r}.answer,4000),'truncated',length(${r}.answer)>4000,
 'branch',${sql.identifier(`w${side}`)}.git->>'branch')`;
}

export async function listPairs(
  actor: Identity,
  source: string,
  key?: string,
  tx: Transaction | typeof db = db,
) {
  const rows = await tx.execute(sql`SELECT p.request_key AS key,${task("a")} AS a,${task("b")} AS b
 FROM workspace_pairs p JOIN workspaces w ON w.id=p.source_id
 JOIN runs a ON a.id=p.run_a JOIN runs b ON b.id=p.run_b
 JOIN sessions sa ON sa.id=a."sessionId" JOIN sessions sb ON sb.id=b."sessionId" JOIN workspaces wa ON wa.id=sa.workspace_id JOIN workspaces wb ON wb.id=sb.workspace_id
 WHERE w.id=${source} AND ${ownedBy(actor, "w")}
 AND (wa.tenant_id,wa.owner_id)=(w.tenant_id,w.owner_id)
 AND (wb.tenant_id,wb.owner_id)=(w.tenant_id,w.owner_id)
 ${key ? sql`AND p.request_key=${key}` : sql``}
 ORDER BY p.created_at DESC,p.request_key LIMIT 20`);
  return rows.map((row) => parallelPair.parse(row));
}

export function startPair(
  actor: Identity,
  source: string,
  key: string,
  input: { a: string; b: string },
) {
  return db.transaction(async (tx) => {
    // Serialize duplicate clicks before allocating either child. No source session or files are copied.
    const [row] = await tx.execute(
      sql`SELECT * FROM workspaces WHERE id=${source} AND ${ownedBy(actor)} FOR UPDATE`,
    );
    if (!row) return;
    const [prior] = await listPairs(actor, source, key, tx);
    if (prior) return prior.a.text === input.a && prior.b.text === input.b ? prior : "KEY_CONFLICT";
    const info = describeWorkspace(row);
    const selected = target.parse(row.target);
    if (!selected || info.status !== "active" || !info.gitEligible || !info.git)
      return "WORKSPACE_UNAVAILABLE";
    const baseline = info.git;
    async function child(side: "a" | "b") {
      const result = await admit(tx, actor, selected, {
        key: randomUUID(),
        text: input[side],
        files: [],
      });
      if (!result || typeof result === "string") throw new Error("Parallel admission failed");
      const git = workspaceGit.parse({
        ...baseline,
        branch: `navi/${result.data.sessionId}/${side}`,
      });
      const [bound] = await tx.execute(sql`UPDATE workspaces SET git=${JSON.stringify(git)}::jsonb
       WHERE session_id=${result.data.sessionId} AND git IS NULL RETURNING id`);
      if (!bound) throw new Error("Missing child workspace");
      return result.data.id;
    }
    const a = await child("a");
    const b = await child("b");
    await tx.execute(
      sql`INSERT INTO workspace_pairs(source_id,request_key,run_a,run_b) VALUES (${source},${key},${a},${b})`,
    );
    const [pair] = await listPairs(actor, source, key, tx);
    if (!pair) throw new Error("Missing parallel receipt");
    return pair;
  });
}
