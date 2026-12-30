import { writeFileSync } from "node:fs";
import { join } from "node:path";
import postgres from "postgres";
import { expect, it } from "vitest";
import { capacity, cluster, submit } from "../fixtures/cluster.ts";

const database = process.env.NAVI_TEST_DATABASE_URL;
it.skipIf(!database)(
  "measures a two-controller burst without duplicate dispatch",
  async () => {
    if (
      !database ||
      !/^reliability_[0-9a-f]{32}$/.test(new URL(database).searchParams.get("search_path") ?? "")
    )
      throw Error("Use pnpm test:load with an isolated database");
    const pool = await cluster();
    const sql = postgres(database, { max: 1 });
    try {
      const [db] = await sql`SELECT current_schema() AS name`;
      expect(db.name).toEqual(new URL(database).searchParams.get("search_path"));
      await pool.start("agent-server");
      const stress = process.env.NAVI_CAPACITY_TEST === "1";
      const users = Array.from({ length: stress ? 500 : 0 }, (_, i) => ({
        tenantId: "load",
        username: `user${i}`,
        ownerId: `u${i}`,
        password: crypto.randomUUID(),
      }));
      function auth(i: number) {
        const user = users[users.length - 1 - i];
        return `Basic ${Buffer.from(`${user.username}:${user.password}`).toString("base64")}`;
      }
      const accounts = stress
        ? { file: join(process.env.HOME ?? "", "load-users.json"), authorization: auth(0) }
        : undefined;
      if (accounts)
        writeFileSync(accounts.file, JSON.stringify(users), { mode: 0o600, flag: "wx" });
      const first = await pool.start("control-plane", accounts);
      const second = await pool.start("control-plane", accounts);
      // Stamp dispatch in the same DB clock domain as Run submission and finish.
      // Instrument only the runner's disposable schema. No production migration.
      await sql`ALTER TABLE ${sql(db.name)}.run_events ADD COLUMN observed_ms double precision DEFAULT extract(epoch FROM clock_timestamp())*1000`;
      for (const count of stress ? [8, 24, 48] : [24]) {
        if (stress) console.log("NAVI_BURST", count);
        const runs = await Promise.all(
          Array.from({ length: count }, (_, i) =>
            submit(
              i % 2 ? first.base : second.base,
              `计算 ${i} × 7`,
              undefined,
              stress ? auth(i) : undefined,
            ),
          ),
        );
        const ids = runs.map((r) => r.id);
        expect(new Set(ids).size).toBe(count);
        await expect
          .poll(
            async () => {
              const [row] =
                await sql`SELECT count(*)::int AS pending FROM runs WHERE status='RUNNING' AND id IN ${sql(ids)}`;
              return row.pending;
            },
            { timeout: 90000, interval: 250 },
          )
          .toBe(0);
        const outcomes = await sql`SELECT id::text,status,answer FROM runs WHERE id IN ${sql(ids)}`;
        expect(outcomes).toHaveLength(count);
        for (const [index, id] of ids.entries()) {
          expect(outcomes.find((r) => r.id === id)).toMatchObject({
            status: "SUCCEEDED",
            answer: `${index} × 7 = ${index * 7}`,
          });
          expect(pool.dispatches.get(id)).toBe(1);
        }
        const [metrics] = await sql`WITH sample AS (
      SELECT r.started, r.finished, e.observed_ms AS sent
      FROM runs r JOIN run_events e ON r.id=e.run_id
      WHERE r.id IN ${sql(ids)} AND e.payload->>'type'='run.started'
    )
    SELECT count(*)::int AS samples,
      round(percentile_cont(0.95) WITHIN GROUP (ORDER BY sent-started)) AS "queueP95Ms",
      round(percentile_cont(0.95) WITHIN GROUP (ORDER BY finished-started)) AS "totalP95Ms",
      round(count(*)*1000000/(max(finished)-min(started)))/1000 AS "runsPerSecond",
      round(sum(finished-sent)*100/(${capacity}::int*(max(finished)-min(started)))) AS "slotUsePercent"
    FROM sample`;
        expect(metrics.samples).toBe(count);
        expect(metrics.queueP95Ms).toBeGreaterThan(0);
        expect(metrics.totalP95Ms).toBeGreaterThan(metrics.queueP95Ms);
        expect(metrics.runsPerSecond).toBeGreaterThan(0);
        expect(metrics.slotUsePercent).toBeGreaterThan(0);
        expect(metrics.slotUsePercent).toBeLessThanOrEqual(100);
        console.log(
          "NAVI_LOAD",
          JSON.stringify({
            controllers: 2,
            agents: 1,
            capacity,
            ...metrics,
            ...(stress && { accounts: users.length }),
          }),
        );
      }
    } finally {
      await pool.close();
      await sql.end();
    }
  },
  120000,
);
