import { expect, it } from "vitest";
import { cluster, kill, state, submit } from "../fixtures/cluster.ts";

const database = process.env.NAVI_TEST_DATABASE_URL;
const longText = `反转 ${"0123456789".repeat(50)}`;
const acceptance = it.skipIf(!database);
acceptance(
  "T07 interrupts an in-flight Run when the Agent Server is killed and never redispatches it",
  async () => {
    const pool = await cluster();
    try {
      const agent = await pool.start("agent-server");
      const { base } = await pool.start("control-plane");
      const key = crypto.randomUUID();
      const active = await submit(base, longText, key);
      await expect
        .poll(() => state(base, active))
        .toMatchObject({ status: "RUNNING", answer: expect.stringMatching(/.+/) });
      await kill(agent.child);
      await expect
        .poll(() => state(base, active), { timeout: 10000 })
        .toMatchObject({ status: "INTERRUPTED", answer: expect.stringMatching(/.+/) });
      await pool.start("agent-server");
      const replay = await submit(base, longText, key);
      expect(replay).toMatchObject({ id: active.id, status: "INTERRUPTED" });
      expect(pool.dispatches.get(active.id)).toBe(1);
    } finally {
      await pool.close();
    }
  },
  40000,
);

acceptance(
  "T09 restarts two competing controllers without replaying uncertain dispatches",
  async () => {
    const pool = await cluster();
    try {
      await pool.start("agent-server");
      const old = await pool.start("control-plane");
      const active = await Promise.all(Array.from({ length: 4 }, () => submit(old.base, longText)));
      await expect.poll(() => active.map((r) => pool.dispatches.get(r.id))).toEqual([1, 1, 1, 1]);
      const queued = await submit(old.base, "计算 24 × 7");
      await kill(old.child);
      expect(pool.dispatches.has(queued.id)).toBe(false);
      const [first, second] = await Promise.all([
        pool.start("control-plane"),
        pool.start("control-plane"),
      ]);
      const outcomes = () => Promise.all(active.map((r) => state(first.base, r)));
      expect((await outcomes()).map((r) => r.status)).toEqual(Array(4).fill("RUNNING"));
      await expect
        .poll(async () => (await outcomes()).map((r) => r.status), {
          timeout: 22000,
          interval: 300,
        })
        .toEqual(Array(4).fill("INTERRUPTED"));
      await expect
        .poll(() => state(second.base, queued), { timeout: 8000 })
        .toMatchObject({ status: "SUCCEEDED", answer: "24 × 7 = 168" });
      for (const run of [...active, queued]) expect(pool.dispatches.get(run.id)).toBe(1);
    } finally {
      await pool.close();
    }
  },
  50000,
);

acceptance(
  "keeps the answer and tool evidence without inferring delivery from a truncated completion",
  async () => {
    const pool = await cluster(true);
    try {
      await pool.start("agent-server");
      const old = await pool.start("control-plane");
      const key = crypto.randomUUID();
      const text = "计算 24 × 7";
      const initial = await submit(old.base, text, key);
      await expect
        .poll(() => state(old.base, initial), { timeout: 10000 })
        .toMatchObject({
          status: "INTERRUPTED",
          answer: "24 × 7 = 168",
          steps: [{ tool: "calculate", status: "success" }],
        });
      expect(pool.completed.has(initial.id)).toBe(true);
      await kill(old.child);
      const replacement = await pool.start("control-plane");
      const receipt = await submit(replacement.base, text, key);
      expect(receipt).toMatchObject({
        id: initial.id,
        status: "INTERRUPTED",
        answer: "24 × 7 = 168",
      });
      expect(await state(replacement.base, initial)).toEqual(receipt);
      expect(pool.dispatches.get(initial.id)).toBe(1);
    } finally {
      await pool.close();
    }
  },
  30000,
);
