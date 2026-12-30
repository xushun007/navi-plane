import { readdir, statfs } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import postgres from "postgres";
import { check, directory, uuid } from "./storage-path.ts";
import { maintain } from "./workspace.ts";

async function inventory(db: postgres.Sql) {
  const [events] = await db`SELECT
    (SELECT count(*)::float8 FROM run_events) AS "runCount",
    pg_total_relation_size('run_events')::float8 AS "runBytes",
    (SELECT count(*)::float8 FROM task_events) AS "taskCount",
    pg_total_relation_size('task_events')::float8 AS "taskBytes"`;
  const [sandboxes] = await db`SELECT
    count(*) FILTER (WHERE sandbox->>'state'='running')::int AS running,
    count(*) FILTER (WHERE sandbox->>'state'='paused')::int AS paused,
    count(*) FILTER (WHERE sandbox->>'state'='released')::int AS released,
    count(*) FILTER (WHERE sandbox_due<=now())::int AS due,
    count(*) FILTER (WHERE sandbox_writer IS NOT NULL)::int AS writers
    FROM sessions`;
  return { events, sandboxes };
}

async function artifacts(db: postgres.Sql, path: string, days: number) {
  const root = resolve(path);
  const { dev } = await directory(root);
  const volume = await statfs(root);
  return db.begin("isolation level repeatable read read only", async (tx) => {
    const [files] =
      await tx`SELECT count(*)::float8 AS count, coalesce(sum(bytes),0)::float8 AS bytes,
      extract(epoch FROM now())::float8*1000 AS ms FROM run_files`;
    const cutoff = files.ms - days * 86400000;
    const sample: { sessionId: string; id: string; bytes: number }[] = [];
    const report = {
      volumeBytes: volume.blocks * volume.bsize,
      availableBytes: volume.bavail * volume.bsize,
      registered: files.count,
      registeredBytes: files.bytes,
      observedBytes: 0,
      missingOrUnsafe: files.count,
      sizeMismatch: 0,
      misplaced: 0,
      skipped: 0,
      unregistered: 0,
      reviewCount: 0,
      reviewBytes: 0,
      sample,
    };
    for (const sessionId of await readdir(root)) {
      const dir = join(root, sessionId);
      if (!uuid(sessionId) || !(await directory(dir, dev).catch(() => null))) {
        report.skipped++;
        continue;
      }
      const [session] = await tx`SELECT NOT EXISTS(
        SELECT FROM runs WHERE "sessionId"=${sessionId}
        AND (status='RUNNING' OR lease_until>now())
      ) AS idle FROM sessions WHERE id=${sessionId}`;
      const names = await readdir(dir);
      const ids = names.filter(uuid);
      report.skipped += names.length - ids.length;
      // A write may land before its Run transaction commits. Only suggest
      // old unregistered files in a known idle session for manual review.
      for (let i = 0; i < ids.length; i += 512) {
        const batch = ids.slice(i, i + 512);
        const rows = await tx<{ id: string; sessionId: string; bytes: number }[]>`
          SELECT f.id,r."sessionId",f.bytes FROM run_files f JOIN runs r ON f.run_id=r.id
          WHERE f.id=ANY(${batch}::uuid[])`;
        const refs = new Map(rows.map((r) => [r.id, r]));
        for (const id of batch) {
          const stat = await check(join(dir, id), dev).catch(() => null);
          if (!stat?.isFile()) {
            report.skipped++;
            continue;
          }
          report.observedBytes += stat.size;
          const ref = refs.get(id);
          if (ref) {
            if (ref.sessionId !== sessionId) report.misplaced++;
            else {
              report.missingOrUnsafe--;
              if (ref.bytes !== stat.size) report.sizeMismatch++;
            }
            continue;
          }
          report.unregistered++;
          if (!session?.idle || stat.mtimeMs >= cutoff) continue;
          report.reviewCount++;
          report.reviewBytes += stat.size;
          if (sample.length < 50) sample.push({ sessionId, id, bytes: stat.size });
        }
      }
    }
    return report;
  });
}

async function main() {
  const { values } = parseArgs({ options: { days: { type: "string", default: "30" } } });
  const days = Number(values.days);
  const { DATABASE_URL: url, NAVI_ARTIFACT_DIR: files, NAVI_DATA_DIR: workspace } = process.env;
  if (
    !url ||
    !/^postgres(ql)?:\/\//.test(url) ||
    !Number.isSafeInteger(days) ||
    days < 1 ||
    days > 36500 ||
    [files, workspace].some((p) => p !== undefined && !isAbsolute(p))
  )
    throw Error("Invalid configuration");
  const db = postgres(url, {
    max: 1,
    onnotice: () => {},
    connection: { default_transaction_read_only: true },
  });
  try {
    const report = {
      mode: "dry-run",
      days,
      ...(await inventory(db)),
      artifacts: files ? await artifacts(db, files, days) : null,
      workspace: workspace ? await maintain(db, workspace, days, false) : null,
    };
    console.log(JSON.stringify(report, null, 2));
  } finally {
    await db.end();
  }
}

main().catch(() => {
  console.error(
    "Storage report unavailable. Check DATABASE_URL, schema, optional absolute NAVI_ARTIFACT_DIR and NAVI_DATA_DIR, permissions and [--days 1..36500]. Dry run only.",
  );
  process.exitCode = 1;
});
