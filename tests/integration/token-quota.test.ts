import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { expect, it, vi } from "vitest";

const url = process.env.NAVI_TEST_DATABASE_URL;
const node = {
  runtimeId: randomUUID(),
  capacity: 12,
  active: 0,
  endpoint: "http://localhost",
  target: null,
};
const alice = { tenantId: randomUUID(), ownerId: "alice" };
const bob = { ...alice, ownerId: "bob" };
const other = { ...alice, tenantId: randomUUID() };
const usage = { input: 1, output: 1, read: 1, write: 1, cost: null };

it("rejects missing or excessive token reservations", async () => {
  try {
    vi.stubEnv("RUN_OWNER_DAILY_TOKENS", "10");
    for (const value of ["0", "11", "-1"]) {
      vi.stubEnv("RUN_TOKEN_RESERVATION", value);
      vi.resetModules();
      await expect(
        import("../../apps/control-plane/src/infrastructure/postgres/limits.ts"),
      ).rejects.toThrow();
    }
  } finally {
    vi.unstubAllEnvs();
  }
});

async function fixture() {
  if (!url) throw Error("Missing database");
  const schema = `quota_${randomUUID().replaceAll("-", "")}`;
  const admin = postgres(url, { onnotice: () => {} });
  await admin`CREATE SCHEMA ${admin(schema)}`;
  const db = new URL(url);
  db.searchParams.set("search_path", schema);
  const sql = postgres(db.href);
  vi.stubEnv("DATABASE_URL", db.href);
  vi.stubEnv("RUN_GLOBAL_CONCURRENCY", "0");
  vi.stubEnv("RUN_OWNER_CONCURRENCY", "0");
  vi.stubEnv("RUN_OWNER_DAILY_TOKENS", "10");
  vi.stubEnv("RUN_TENANT_DAILY_TOKENS", "16");
  vi.stubEnv("RUN_TOKEN_RESERVATION", "6");
  async function connect() {
    vi.resetModules();
    return import("../../apps/control-plane/src/storage.ts");
  }
  const a = await connect(),
    b = await connect();
  async function claim(actor = alice) {
    const r = await a.submit(actor, null, "test", randomUUID());
    if (!r || typeof r === "string") throw Error("Missing Run");
    const lease = await a.claim(r.data.id);
    if (!lease) throw Error("Missing lease");
    return lease;
  }
  return {
    sql,
    a,
    b,
    claim,
    async close() {
      vi.unstubAllEnvs();
      await Promise.all([a.closeStore(), b.closeStore(), sql.end()]);
      await admin`DROP SCHEMA ${admin(schema)} CASCADE`;
      await admin.end();
    },
  };
}
it.skipIf(!url)(
  "serializes concurrent reservations, settles once and isolates tenants",
  async () => {
    const { sql, a, b, claim, close } = await fixture();
    try {
      const one = await claim(),
        two = await claim();
      const results = await Promise.all([a.dispatch(one, [node]), b.dispatch(two, [node])]);
      expect(results.filter(Boolean)).toHaveLength(1);
      const [winner, loser] = results[0] ? [one, two] : [two, one];
      expect(
        (await sql`SELECT status,dispatched,failure,quota_day FROM runs WHERE id=${loser.id}`)[0],
      ).toMatchObject({
        status: "FAILED",
        dispatched: false,
        failure: "token_quota",
        quota_day: null,
      });
      expect(await a.succeed(winner, null, usage)).toBe(true);
      expect(await b.succeed(winner, null, { ...usage, input: 99 })).toBe(false);
      const next = await claim();
      expect(await b.dispatch(next, [node])).toBeDefined();
      expect(await a.dispatch(await claim(bob), [node])).toBeDefined();
      expect(await a.dispatch(await claim({ ...bob, ownerId: "third" }), [node])).toBeUndefined();
      expect(await a.dispatch(await claim(other), [node])).toBeDefined();
      expect(
        (await sql`SELECT state,charged::int FROM run_token_charges WHERE id=${winner.id}`)[0],
      ).toEqual({ state: "settled", charged: 4 });
      await a.succeed(next, null, { ...usage, input: 12 });
      expect(
        (await sql`SELECT charged::int FROM run_token_charges WHERE id=${next.id}`)[0].charged,
      ).toBe(15);
      expect(await b.dispatch(await claim(), [node])).toBeUndefined();
    } finally {
      await close();
    }
  },
);
it.skipIf(!url)(
  "releases only confirmed rejections and carries uncertain spend until UTC rollover",
  async () => {
    const { sql, a, b, claim, close } = await fixture();
    try {
      const refused = await claim();
      await a.dispatch(refused, [node]);
      expect(await a.rejectDispatch(refused, node.runtimeId)).toBe(true);
      const cancelled = await claim();
      expect(await b.dispatch(cancelled, [node])).toBeDefined();
      await a.cancelRun(alice, cancelled.id);
      expect(await b.dispatch(await claim(), [node])).toBeUndefined();
      expect(
        (await sql`SELECT state,charged::int FROM run_token_charges ORDER BY charged`).map(
          (r) => r.state,
        ),
      ).toEqual(["released", "unconfirmed"]);
      await sql`UPDATE runs SET quota_day=quota_day-1 WHERE id=${cancelled.id}`;
      const run = await claim();
      expect(await a.dispatch(run, [node])).toBeDefined();
      await sql`UPDATE runs SET context='{"modelProgress":{"input":9}}' WHERE id=${run.id}`;
      await b.succeed(run, null, usage);
      expect(
        (await sql`SELECT state,charged::int FROM run_token_charges WHERE id=${run.id}`)[0],
      ).toEqual({ state: "unconfirmed", charged: 12 });
      expect(await a.dispatch(await claim(), [node])).toBeUndefined();
    } finally {
      await close();
    }
  },
);
