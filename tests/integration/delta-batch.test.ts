import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { localPrincipal } from "../../apps/control-plane/src/http/identity.ts";
import { deltaBatch } from "../../apps/control-plane/src/modules/runs/delta-batch.ts";
import { applyRunEvent } from "../../packages/protocol/src/index.ts";

const url = process.env.NAVI_TEST_DATABASE_URL;
describe.skipIf(!url)("batched PostgreSQL deltas", () => {
  let store: typeof import("../../apps/control-plane/src/infrastructure/postgres/store.ts");
  let sql: ReturnType<typeof postgres>;
  beforeAll(async () => {
    if (!url) throw new Error("Use an isolated database");
    vi.stubEnv("DATABASE_URL", url);
    sql = postgres(url);
    store = await import("../../apps/control-plane/src/infrastructure/postgres/store.ts");
  });
  afterAll(async () => {
    await store.closeStore();
    await sql.end();
    vi.unstubAllEnvs();
  });
  async function begin() {
    const session = await store.createSession(localPrincipal, null);
    const submitted = await store.submit(localPrincipal, session.id, "sample", randomUUID());
    if (!submitted || typeof submitted === "string") throw new Error("Missing submission");
    const initial = submitted.data;
    const lease = await store.claim(initial.id);
    if (!lease) throw new Error("Missing lease");
    const controller = new AbortController();
    const batch = deltaBatch(
      controller,
      async (text, type) => (await store.append(lease, text, type)).length === 1,
    );
    return { initial, lease, batch, controller };
  }
  it("reduces writes for long streams while preserving replay order and all text", async () => {
    const chunks = Array.from(
      { length: 1024 },
      (_, i) => String(i).padStart(4, "0") + "a".repeat(124),
    );
    async function measure(batched: boolean) {
      const { initial, lease, batch } = await begin();
      const started = performance.now();
      let firstMs = 0;
      for (const [index, text] of chunks.entries()) {
        if (batched) await batch.feed("delta", text);
        else await store.append(lease, text, "delta");
        if (!index) firstMs = performance.now() - started;
      }
      await batch.boundary();
      const elapsedMs = performance.now() - started;
      const current = await store.getRun(localPrincipal, lease.id);
      expect(current?.answer).toBe(chunks.join(""));
      await store.finish(lease, "INTERRUPTED");
      if (batched) {
        let replay = initial;
        while (replay.status === "RUNNING") {
          const events = await store.eventPage(localPrincipal, lease.id, replay.sequence);
          if (!events.length) throw new Error("Incomplete replay");
          for (const event of events) {
            expect(event.sequence).toBe(replay.sequence + 1);
            if (event.type === "run.finished") expect(replay.answer).toBe(current?.answer);
            replay = applyRunEvent(replay, event);
          }
        }
      }
      return { firstMs, elapsedMs, writes: Number(current?.sequence) - initial.sequence };
    }
    const direct = await measure(false);
    const batched = await measure(true);
    console.info("delta batch benchmark", { direct, batched });
    expect(direct.writes).toBe(chunks.length);
    expect(batched.writes).toBeLessThan(direct.writes / 4);
  }, 20000);

  it.each(["cancel", "replace"])("rejects a pending batch after %s", async (mode) => {
    const { lease, batch, controller } = await begin();
    await batch.feed("delta", "saved");
    if (mode === "cancel") await store.cancelRun(localPrincipal, lease.id);
    else {
      await sql`UPDATE runs SET lease_until=clock_timestamp()-interval '1 second' WHERE id=${lease.id}`;
      const replacement = await store.claim(lease.id);
      if (!replacement) throw new Error("Missing replacement");
      await store.append(replacement, "new", "delta");
    }
    // Simulate a delayed frame arriving before the old process notices lease loss.
    await batch.feed("delta", "stale");
    await batch.boundary();
    expect(controller.signal.aborted).toBe(true);
    expect((await store.getRun(localPrincipal, lease.id))?.answer).toBe(
      mode === "cancel" ? "saved" : "savednew",
    );
    await store.cancelRun(localPrincipal, lease.id);
  });
});
