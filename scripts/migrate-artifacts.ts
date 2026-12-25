import { mkdir } from "node:fs/promises";
import { isAbsolute } from "node:path";
import postgres from "postgres";
import { localArtifacts } from "../apps/control-plane/src/infrastructure/files/artifacts.ts";

const root = process.env.NAVI_ARTIFACT_DIR;
const url = process.env.DATABASE_URL;
if (!url || !root || !isAbsolute(root) || process.argv[2] !== "--offline-copy")
  throw new Error(
    "Use --offline-copy with a backup database URL and a new absolute NAVI_ARTIFACT_DIR",
  );
const files = localArtifacts(root);
const db = postgres(url, { max: 1 });
try {
  const count = await db.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(4311006)`;
    await tx`LOCK TABLE sessions,runs,run_files,html_revisions,project_revisions IN ACCESS EXCLUSIVE MODE NOWAIT`;
    const [baseline] =
      await tx`SELECT FROM pg_constraint WHERE conrelid='sessions'::regclass AND conname='session_workspace_state_v1'`;
    if (!baseline) throw new Error("Expected the workspace v1 database");
    const [active] = await tx`SELECT FROM runs WHERE status='RUNNING' LIMIT 1`;
    if (active) throw new Error("Drain runs before migrating");
    await tx`ALTER TABLE run_files ADD COLUMN bytes integer CHECK(bytes BETWEEN 1 AND 5242880), ADD COLUMN sha256 text CHECK(sha256 ~ '^[0-9a-f]{64}$')`;
    await tx`UPDATE run_files SET bytes=octet_length(data),sha256=encode(sha256(data),'hex')`;
    const [invalid] = await tx`WITH refs AS (
      SELECT f->>'id' AS id, f->>'sha256' AS hash FROM runs, jsonb_array_elements(files) f
      UNION ALL SELECT file_id::text,sha256 FROM html_revisions
      UNION ALL SELECT f->>'id',f->>'sha256' FROM project_revisions,jsonb_array_elements(files) f
    ) SELECT FROM refs FULL JOIN run_files ON run_files.id::text=refs.id
      WHERE refs.hash IS DISTINCT FROM run_files.sha256 LIMIT 1`;
    if (invalid) throw new Error("File manifest integrity check failed");
    await mkdir(root, { mode: 0o700 });
    let n = 0;
    let after: string | null = null;
    while (true) {
      const rows: { sessionId: string; id: string; bytes: number; sha256: string; data: Buffer }[] =
        await tx`
        SELECT f.*,r."sessionId" FROM run_files f JOIN runs r ON f.run_id=r.id
        WHERE ${after}::uuid IS NULL OR f.id>${after} ORDER BY f.id LIMIT 4`;
      if (!rows.length) break;
      for (const row of rows) {
        await files.put(row, row.data);
        await files.get(row);
        after = row.id;
        n++;
      }
    }
    await tx`ALTER TABLE run_files ALTER COLUMN bytes SET NOT NULL, ALTER COLUMN sha256 SET NOT NULL, DROP COLUMN data`;
    return n;
  });
  console.log("Verified and migrated files", count);
} finally {
  await db.end();
}
