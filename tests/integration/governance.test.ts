import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { expect, it, vi } from "vitest";

const url = process.env.NAVI_TEST_DATABASE_URL;
const node = {
  runtimeId: randomUUID(),
  capacity: 8,
  active: 0,
  endpoint: "http://localhost",
  target: null,
};
const alice = { tenantId: randomUUID(), ownerId: "alice" };
const bob = { ...alice, ownerId: "bob" };
const other = { ...alice, tenantId: randomUUID() };

async function isolated(global: number, owner: number) {
  if (!url) throw Error("Missing isolated DB");
  const admin = postgres(url, { onnotice: () => {} });
  const schema = `queue_${randomUUID().replaceAll("-", "")}`;
  const database = new URL(url);
  database.searchParams.set("search_path", schema);
  await admin`CREATE SCHEMA ${admin(schema)}`;
  vi.stubEnv("DATABASE_URL", database.href);
  vi.stubEnv("RUN_GLOBAL_CONCURRENCY", String(global));
  vi.stubEnv("RUN_OWNER_CONCURRENCY", String(owner));
  const connect = () => {
    vi.resetModules();
    return import("../../apps/control-plane/src/storage.ts");
  };
  const a = await connect(),
    b = await connect();
  async function submit(actor: typeof alice) {
    const result = await a.submit(actor, null, "go", randomUUID());
    if (!result || typeof result === "string") throw Error("Missing run");
    return result.data.id;
  }
  return {
    a,
    b,
    submit,
    async close() {
      await Promise.all([a.closeStore(), b.closeStore()]);
      await admin`DROP SCHEMA ${admin(schema)} CASCADE`;
      await admin.end();
      vi.unstubAllEnvs();
    },
  };
}

it.skipIf(!url)(
  "rotates claim opportunities across replicas while preserving owner FIFO",
  async () => {
    const { a, b, submit, close } = await isolated(0, 0);
    try {
      const first = await submit(alice),
        second = await submit(alice),
        third = await submit(alice);
      const next = await submit(bob),
        last = await submit(bob);
      expect((await a.claim())?.id).toBe(first);
      expect((await b.claim())?.id).toBe(next);
      expect((await a.claim())?.id).toBe(second);
      expect((await b.claim())?.id).toBe(last);
      expect((await a.claim())?.id).toBe(third);
    } finally {
      await close();
    }
  },
);

it.skipIf(!url)(
  "caps live probes and dispatches across workers, releases capacity on yield and cancel",
  async () => {
    const { a, b, submit, close } = await isolated(2, 1);
    try {
      const first = await submit(alice),
        second = await submit(alice);
      const next = await submit(other),
        last = await submit(bob);
      const leases = await Promise.all([a.claim(), b.claim(), a.claim(), b.claim()]);
      const mine = leases.find((x) => x?.id === first),
        theirs = leases.find((x) => x?.id === next);
      expect(leases.filter(Boolean)).toHaveLength(2);
      if (!mine || !theirs) throw Error("tenant boundaries lost");
      expect(await a.claim(second)).toBeUndefined();
      expect(await b.claim(last)).toBeUndefined();
      expect(await a.dispatch(mine, [node])).toBe(node);
      const feed = await b.listExecutions(alice, "active");
      expect(feed.resources).toEqual({
        active: 1,
        preparing: 0,
        queued: 1,
        ownerLimit: 1,
        globalFull: true,
      });
      expect(feed.items.map((r) => r.id)).toEqual([second, first]);
      expect((await b.listExecutions(other, "active")).resources?.preparing).toBe(1);
      await b.dispatch(theirs, []);
      expect(await a.renew(theirs)).toBe(false);
      expect(await b.claim(second)).toBeUndefined();
      expect((await a.claim())?.id).toBe(last);
      await b.cancelRun(alice, first);
      expect((await a.claim())?.id).toBe(second);
    } finally {
      await close();
    }
  },
);

it.skipIf(!url)(
  "rechecks limits at dispatch for leases acquired before a tighter policy",
  async () => {
    const { a, submit, close } = await isolated(0, 0);
    try {
      const leases = await Promise.all(
        [alice, alice, bob, other].map(async (actor) => {
          const lease = await a.claim(await submit(actor));
          if (!lease) throw Error("Expected an unconstrained lease");
          return lease;
        }),
      );
      vi.stubEnv("RUN_GLOBAL_CONCURRENCY", "2");
      vi.stubEnv("RUN_OWNER_CONCURRENCY", "1");
      vi.resetModules();
      const worker = await import("../../apps/control-plane/src/storage.ts");
      try {
        const attempts = await Promise.all(
          leases.slice(0, 2).map((lease) => worker.dispatch(lease, [node])),
        );
        expect(attempts.filter(Boolean)).toHaveLength(1);
        expect(await worker.dispatch(leases[2], [node])).toBe(node);
        expect(await worker.dispatch(leases[3], [node])).toBeUndefined();
        expect(await worker.renew(leases[3])).toBe(false);
        expect((await worker.listExecutions(other, "active")).resources).toEqual({
          ownerLimit: 1,
          active: 0,
          queued: 1,
          preparing: 0,
          globalFull: true,
        });
      } finally {
        await worker.closeStore();
      }
    } finally {
      await close();
    }
  },
);
