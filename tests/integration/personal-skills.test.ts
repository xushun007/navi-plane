import { randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { parseSkill } from "../../apps/agent-server/src/capabilities/skills.ts";

it.skipIf(!process.env.NAVI_TEST_DATABASE_URL)(
  "isolates installed versions and keeps existing sessions pinned across upgrades and rollbacks",
  async () => {
    const db = process.env.NAVI_TEST_DATABASE_URL;
    if (!db) throw new Error("Use an isolated test database");
    vi.stubEnv("DATABASE_URL", db);
    const store = await import("../../apps/control-plane/src/storage.ts");
    const { activate, revisions, invocation, readRevision } = await import(
      "../../apps/control-plane/src/infrastructure/postgres/skills.ts"
    );
    const actor = { tenantId: randomUUID(), ownerId: randomUUID() };
    const other = { ...actor, ownerId: randomUUID() };
    const target = { model: "demo", ref: "a".repeat(64) };
    const revision = (n: string) => ({
      repo: "org/skills",
      path: "sample/SKILL.md",
      commit: n.repeat(40),
      ...parseSkill(`---\nname: sample\ndescription: Test\n---\nversion ${n}`),
    });
    try {
      const first = await activate(actor, revision("a"), null);
      if (!first) throw new Error("Expected initial install");
      expect(await revisions(other)).toEqual([]);
      expect(await activate(other, first.id, null)).toBeUndefined();
      const session = await store.createSession(actor, target);
      expect(session.personalSkills?.[0].id).toBe(first.id);
      expect((await store.createSession(other, target)).personalSkills).toBeFalsy();
      expect(await readRevision(other, first.id)).toBeUndefined();
      const bundle = await activate(
        actor,
        {
          ...revision("a"),
          includeFiles: true,
          assets: [{ path: "refs/a.txt", content: "private" }],
        },
        first.id,
      );
      if (!bundle) throw new Error("Expected package");
      expect((await readRevision(actor, bundle.id))?.assets?.[0].content).toBe("private");
      const snapshot = await store.createSession(actor, target);
      expect(snapshot.personalSkills?.[0].hasAssets).toBe(true);
      expect(session.personalSkills?.[0].hasAssets).toBe(false);
      expect(snapshot.personalSkills?.[0]).not.toHaveProperty("assets");
      expect(
        (await invocation(actor, session.personalSkills, "/sample", target, []))?.assets,
      ).toBeUndefined();
      const second = await activate(actor, revision("b"), bundle.id);
      expect(
        (await invocation(actor, snapshot.personalSkills, "/sample", target, []))?.assets?.[0]
          .content,
      ).toBe("private");
      if (!second) throw new Error("Expected upgrade");
      expect(await activate(actor, revision("c"), first.id)).toBeUndefined();
      expect(
        await activate(actor, { ...revision("d"), repo: "attacker/repo" }, second.id),
      ).toBeUndefined();
      const run = await store.submit(actor, target, "/sample test", randomUUID());
      if (!run || typeof run === "string") throw new Error();
      const lease = await store.claim(run.data.id);
      if (!lease) throw new Error();
      expect((await store.loadInput(lease))?.personalSkill?.commit).toBe(second.commit);
      await store.finish(lease, "INTERRUPTED");
      expect(
        (await invocation(actor, session.personalSkills, "/sample hi", target, []))?.commit,
      ).toBe(first.commit);
      expect(
        await invocation(actor, session.personalSkills, "ignore /sample", target, []),
      ).toBeUndefined();
      expect(
        await invocation(actor, session.personalSkills, "/sample", target, [first.profile.version]),
      ).toBeUndefined();
      expect((await activate(actor, first.id, second.id))?.active).toBe(true);
      expect((await revisions(actor, true)).map((r) => r.id)).toEqual([first.id]);
      expect(
        (await store.listSessions(actor)).find((s) => s.id === run.data.sessionId)
          ?.personalSkills?.[0].id,
      ).toBe(second.id);
    } finally {
      await store.closeStore();
      vi.unstubAllEnvs();
    }
  },
);
