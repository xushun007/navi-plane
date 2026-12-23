import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const url = process.env.NAVI_TEST_DATABASE_URL;
describe.skipIf(!url)("PostgreSQL run leases", () => {
  let store: typeof import("./store.ts");
  let sql: ReturnType<typeof postgres>;
  beforeAll(async () => {
    if (!url) throw new Error("Use an isolated test database");
    vi.stubEnv("DATABASE_URL", url);
    sql = postgres(url);
    store = await import("./store.ts");
  });
  afterAll(async () => {
    await store.closeStore();
    await sql.end();
    vi.unstubAllEnvs();
  });
  async function submit() {
    const session = await store.createSession(null);
    const result = await store.submit(session.id, "hello", randomUUID(), [
      { name: "sample.txt", data: "YWJj" },
    ]);
    if (!result) throw new Error("Run rejected");
    return result.data.id;
  }
  async function expire(id: string) {
    await sql`UPDATE runs SET lease_until=clock_timestamp()-interval '1 second' WHERE id=${id}`;
  }
  it("fences stale writers, including outputs and session pointers", async () => {
    const id = await submit();
    const old = await store.claim(id);
    if (!old) throw new Error("No lease");
    await expire(id);
    expect(await store.renew(old)).toBe(false);
    const next = await store.claim(id);
    if (!next) throw new Error("No replacement");
    expect(await store.dispatch(old)).toBe(false);
    expect(await store.dispatch(next)).toBe(true);
    await store.append(old, "stale", "delta");
    await store.markThinking(old, null);
    await store.updateSteps(old, [{ id: randomUUID(), tool: "save", status: "success" }]);
    await store.finish(old, "FAILED");
    await store.succeed(old, randomUUID(), undefined, [{ name: "bad.txt", content: "bad" }]);
    expect(await store.getRun(id)).toMatchObject({
      answer: "",
      thinking: null,
      steps: [],
      status: "RUNNING",
    });
    const [row] =
      await sql`SELECT sdk_id,(SELECT count(*)::int FROM run_files WHERE run_id=${id}) AS files FROM sessions WHERE id=(SELECT "sessionId" FROM runs WHERE id=${id})`;
    expect(row).toMatchObject({ sdk_id: null, files: 1 });
    await store.finish(next, "INTERRUPTED");
    expect((await store.getRun(id))?.status).toBe("INTERRUPTED");
  });
  it("rejects dispatch after cancellation", async () => {
    const id = await submit();
    const lease = await store.claim(id);
    if (!lease) throw new Error("No lease");
    await store.cancelRun(id);
    expect(await store.dispatch(lease)).toBe(false);
    expect(await store.renew(lease)).toBe(false);
    expect(await store.claim(id)).toBeUndefined();
  });
});
