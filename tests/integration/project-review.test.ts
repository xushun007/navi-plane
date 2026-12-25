import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { localPrincipal as actor } from "../../apps/control-plane/src/http/identity.ts";
import { projectHistory, run } from "../../packages/protocol/src/index.ts";

const url = process.env.NAVI_TEST_DATABASE_URL;
it.skipIf(!url)(
  "pins the manually edited project, protects pending changes and atomically applies a review",
  async () => {
    if (!url) throw new Error("Missing isolated database");
    vi.stubEnv("DATABASE_URL", url);
    vi.stubEnv("NAVI_USERS", "");
    vi.stubEnv("LOG_LEVEL", "silent");
    const { app } = await import("../../apps/control-plane/src/http/app.ts");
    const store = await import("../../apps/control-plane/src/infrastructure/postgres/store.ts");
    try {
      const { id } = await store.createSession(actor, null);
      const other = await store.createSession(actor, null);
      const path = `/v1/sessions/${id}`;
      const post = (url: string, payload: object, key: string = randomUUID()) =>
        app.inject({ method: "POST", url, headers: { "idempotency-key": key }, payload });
      async function claim(id: string) {
        const lease = await store.claim(id);
        if (!lease) throw new Error("Missing lease");
        return lease;
      }
      const first = run.parse((await post(`${path}/runs`, { text: "new" })).json());
      const name = "App.tsx";
      const appSource = "export default () => <h1>Original</h1>";
      const userSource = appSource.replace("Original", "Manual");
      const proposed = userSource.replace("Manual", "Manual with theme");
      const style = { name: "style.css", content: "h1{}" };
      await store.succeed(await claim(first.id), null, undefined, [
        { name, content: appSource },
        style,
      ]);
      const entry = (await store.getRun(actor, first.id))?.files[0];
      if (!entry) throw new Error("No entry");
      const versions = `${path}/files/${entry.id}/project-versions`;
      const history = async () => projectHistory.parse((await app.inject(versions)).json());
      const saved = projectHistory.parse(
        await store.projectVersions(actor, id, entry.id, {
          baseVersion: 1,
          files: [{ name, content: userSource }],
        }),
      );
      const ref = { fileId: entry.id, baseId: saved[1][0].id, projectVersion: 2 };
      const payload = { artifact: ref, text: "add theme" };
      expect((await post(`/v1/sessions/${other.id}/runs`, payload)).statusCode).toBe(404);
      expect(
        (await post(`${path}/runs`, { ...payload, artifact: { ...ref, baseId: entry.id } }))
          .statusCode,
      ).toBe(409);
      async function proposal() {
        const key = randomUUID();
        const turn = run.parse((await post(`${path}/runs`, payload, key)).json());
        expect(
          (await post(`${path}/runs`, { ...payload, artifact: { ...ref, projectVersion: 1 } }, key))
            .statusCode,
        ).toBe(409);
        const lease = await claim(turn.id);
        const input = await store.loadInput(lease);
        expect(input?.projectSource).toEqual([{ name, content: userSource }, style]);
        expect(input?.artifactSource).toBeUndefined();
        await store.succeed(lease, null, undefined, [{ name, content: proposed }]);
        expect((await history()).length).toBe(2);
        expect(await store.reviewProject({ ...actor, ownerId: "other" }, turn.id)).toBeNull();
        return `/v1/runs/${turn.id}/project-review`;
      }
      const rejected = await proposal();
      expect((await post(rejected, { action: "reject" })).json()).toEqual({ status: "rejected" });
      const stale = await proposal();
      const review = await proposal();
      expect((await app.inject(review)).json()).toEqual({ status: "pending" });
      expect((await post(review, { action: "apply", files: [style] })).statusCode).toBe(400);
      const forged = await post(review, {
        action: "apply",
        files: [{ name, content: `${proposed}// forged` }],
      });
      expect(forged.statusCode).toBe(400);
      expect(forged.json()).toEqual({ code: "INVALID_REVIEW" });
      expect((await app.inject(review)).json()).toEqual({ status: "pending" });
      expect(await history()).toEqual(saved);
      const change = { action: "apply", files: [{ name, content: proposed }] };
      const results = await Promise.all([post(review, change), post(review, change)]);
      for (const r of results) expect(r.json()).toEqual({ status: "applied", version: 3 });
      expect((await post(stale, change)).statusCode).toBe(409);
      expect((await post(rejected, change)).json()).toEqual({ status: "rejected" });
      const chain = await history();
      expect(chain).toHaveLength(3);
      expect(chain[2][1]).toEqual(chain[0][1]);
      expect((await store.download(actor, id, chain[2][0].id))?.data.toString()).toBe(proposed);
      expect((await post(`${path}/runs`, payload)).statusCode).toBe(409);
    } finally {
      await app.close();
      await store.closeStore();
      vi.unstubAllEnvs();
    }
  },
);
