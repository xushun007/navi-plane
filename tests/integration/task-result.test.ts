import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { taskDetail } from "../../packages/protocol/src/public.ts";

it.skipIf(!process.env.NAVI_TEST_DATABASE_URL)(
  "checks the latest structured response on delivery without approving a business verdict",
  async () => {
    vi.stubEnv("DATABASE_URL", process.env.NAVI_TEST_DATABASE_URL);
    vi.stubEnv("NAVI_USERS", "");
    vi.stubEnv("LOG_LEVEL", "silent");
    const { app } = await import("../../apps/control-plane/src/http/app.ts");
    const store = await import("../../apps/control-plane/src/storage.ts");
    const { localPrincipal } = await import("../../apps/control-plane/src/identity/provider.ts");
    const post = (path: string, payload: object) =>
      app.inject({
        method: "POST",
        url: `/v1/tasks${path}`,
        headers: { "idempotency-key": randomUUID() },
        payload,
      });
    const resultSchema = {
      type: "object",
      properties: {
        verdict: { type: "string", enum: ["pass", "revise"] },
        findings: {
          type: "array",
          items: {
            type: "object",
            properties: { line: { type: "integer" } },
            required: ["line"],
            additionalProperties: false,
          },
        },
      },
      required: ["verdict", "findings"],
      additionalProperties: false,
    };
    const spec = {
      goal: "Review",
      criteria: "test",
      deliverable: "report",
      inputVersion: "v1",
      resultSchema,
    };
    try {
      expect(
        (await post("", { ...spec, autoAccept: { name: "a.txt", sha256: "a".repeat(64) } }))
          .statusCode,
      ).toBe(400);
      const created = await post("", spec);
      expect(created.statusCode).toBe(200);
      const path = `/${created.json().id}`;
      const read = async () => taskDetail.parse((await app.inject(`/v1/tasks${path}`)).json());
      const act = (payload: object) => post(`${path}/actions`, payload);
      async function attempt(revision: number, answer: string) {
        expect((await act({ action: "run", revision, instruction: "check" })).statusCode).toBe(200);
        const current = await read();
        expect(current.result).toBeUndefined();
        const runId = current.attempts[0].id;
        const lease = await store.claim(runId);
        if (!lease) throw Error();
        const run = await store.getRun(localPrincipal, runId);
        expect(run?.text).toContain("JSON Schema");
        expect(run?.text).toContain("findings");
        await store.append(lease, answer, "delta");
        expect(await store.succeed(lease, null)).toBe(true);
        return { runId, revision: revision + 1, note: "review" };
      }
      const bad = await attempt(0, JSON.stringify({ verdict: "pass", findings: [{ line: "1" }] }));
      expect((await read()).result).toMatchObject({ status: "invalid", reason: "SCHEMA_MISMATCH" });
      expect((await act({ ...bad, action: "accept" })).json()).toEqual({
        code: "INVALID_TASK_RESULT",
      });
      expect((await act({ ...bad, action: "reject" })).statusCode).toBe(200);
      const value = { verdict: "revise", findings: [{ line: 20 }] };
      const good = await attempt(2, JSON.stringify(value));
      expect((await read()).status).toBe("REVIEW");
      expect((await act({ ...good, runId: bad.runId, action: "accept" })).statusCode).toBe(409);
      expect((await act({ ...good, action: "accept" })).statusCode).toBe(200);
      expect(await read()).toMatchObject({
        status: "DELIVERED",
        result: { status: "valid", value, runId: good.runId },
      });
    } finally {
      await app.close();
      await store.closeStore();
      vi.unstubAllEnvs();
    }
  },
);
