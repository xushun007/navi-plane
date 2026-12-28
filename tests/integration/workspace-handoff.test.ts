import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { expect, it } from "vitest";
import { parseEnvironment } from "../../apps/agent-server/src/sandbox/environment.ts";
import {
  claimHandoff,
  fingerprint,
  handoffRef,
  publishHandoff,
} from "../../scripts/workspace-handoff.ts";

it.skipIf(!process.env.NAVI_TEST_DATABASE_URL)(
  "accepts exactly one matching recovery host after the original connection closes",
  async () => {
    const database = process.env.NAVI_TEST_DATABASE_URL;
    if (!database) throw Error();
    const marker = randomUUID();
    const sid = randomUUID();
    const config = {
      apiUrl: "https://api.example.org",
      domain: "example.org",
      apiKey: "first",
      template: "test",
      maxConcurrent: 1,
      idleSeconds: 600,
      allowInternet: false,
      agenticFS: { volume: "test" },
    };
    const ref = handoffRef(config, marker);
    const a = postgres(database);
    try {
      await publishHandoff(a, marker, ref, "A", "guest-A", sid);
    } finally {
      await a.end();
    }
    const b = postgres(database);
    try {
      expect(await claimHandoff(b, marker, ref, "A", sid)).toBeUndefined();
      expect(await claimHandoff(b, marker, ref, "B", randomUUID())).toBeUndefined();
      for (const changed of [
        { apiKey: "second" },
        { agenticFS: { volume: "other" } },
        {
          environment: parseEnvironment(
            '{"id":"new","version":"1","prepare":"true","check":"true"}',
          ),
        },
      ]) {
        expect(
          await claimHandoff(b, marker, handoffRef({ ...config, ...changed }, marker), "B", sid),
        ).toBeUndefined();
      }
      const received = await Promise.all(
        ["B", "C"].map((host) => claimHandoff(b, marker, ref, host, sid)),
      );
      expect(received.filter(Boolean)).toEqual([fingerprint("guest-A")]);
      expect(await claimHandoff(b, marker, ref, "D", sid)).toBeUndefined();
    } finally {
      await b`DELETE FROM navi_test_handoffs WHERE marker=${marker}`;
      await b.end();
    }
  },
);
