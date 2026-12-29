import { randomUUID } from "node:crypto";
import { mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import postgres from "postgres";
import { expect, it, vi } from "vitest";
import { parseEnvironment } from "../../apps/agent-server/src/sandbox/environment.ts";
import { encodeState } from "../../apps/agent-server/src/workspace/work-file.ts";
import { prepareWorkspace } from "../../apps/agent-server/src/workspace/workspace.ts";
import {
  checkpointBinding,
  checkpointMatches,
  claimCheckpoint,
  isForeignCheckpoint,
  proveTranscript,
  publishCheckpoint,
} from "../../scripts/workspace-checkpoint.ts";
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

it.skipIf(!process.env.NAVI_TEST_DATABASE_URL)(
  "refuses foreign checkpoint claims without consuming the owner's SDK recovery",
  async () => {
    const database = process.env.NAVI_TEST_DATABASE_URL;
    if (!database) throw Error();
    const sql = postgres(database);
    const marker = randomUUID(),
      sessionId = randomUUID();
    const config = {
      apiUrl: "https://api.example.org",
      domain: "example.org",
      apiKey: "owner",
      template: "test",
      idleSeconds: 600,
      maxConcurrent: 1,
      allowInternet: false,
    };
    const binding = checkpointBinding(config, marker);
    const other = checkpointBinding({ ...config, apiKey: "other" }, marker);

    const root = await mkdtemp(join(tmpdir(), "navi-shared-sdk-"));
    vi.stubEnv("NAVI_DATA_DIR", root);
    let published = false;
    try {
      const staged = await prepareWorkspace({ sessionId, workspaceVersion: null });
      await writeFile(
        join(staged.cwd, ".navi-shell.json"),
        encodeState({
          files: [["/work/proof.txt", Buffer.from(marker).toString("base64")]],
          directories: [],
        }),
        { mode: 0o600 },
      );
      const checkpoint = await staged.checkpoint();
      await staged.discard();
      if (!checkpoint) throw Error("Expected published checkpoint");
      const receipt = { marker, sessionId, host: "A", checkpoint, binding };
      expect(await checkpointMatches(sessionId, checkpoint, marker)).toBe(true);
      expect(await checkpointMatches(sessionId, checkpoint, randomUUID())).toBe(false);
      expect(await checkpointMatches(sessionId, randomUUID(), marker)).toBe(false);
      const sdk = await proveTranscript(sessionId, marker);
      await publishCheckpoint(sql, receipt, "instance-a", sdk);
      published = true;
      expect(await isForeignCheckpoint(sql, marker, binding, "B")).toBe(false);
      expect(await isForeignCheckpoint(sql, marker, other, "A")).toBe(false);
      expect(
        await isForeignCheckpoint(
          sql,
          marker,
          checkpointBinding({ ...config, template: "changed" }, marker),
          "B",
        ),
      ).toBe(false);
      expect(await isForeignCheckpoint(sql, marker, other, "B")).toBe(true);
      expect(await claimCheckpoint(sql, receipt)).toBeUndefined();
      expect(
        await claimCheckpoint(sql, { ...receipt, host: "B", checkpoint: randomUUID() }),
      ).toBeUndefined();
      expect(await claimCheckpoint(sql, { ...receipt, host: "B", binding: other })).toBeUndefined();
      const results = await Promise.all(
        ["B", "C"].map((host) => claimCheckpoint(sql, { ...receipt, host })),
      );
      const accepted = results.filter((r) => r !== undefined);
      expect(accepted).toEqual([{ instance: fingerprint("instance-a"), sdk }]);
      expect(await isForeignCheckpoint(sql, marker, other, "D")).toBe(false);
      const next = await proveTranscript(sessionId, marker, accepted[0].sdk);
      expect(next.workspaceVersion).not.toBe(sdk.workspaceVersion);
      await rename(join(root, sessionId), join(root, "detached"));
      await expect(proveTranscript(sessionId, marker, sdk)).rejects.toThrow("SDK proof failed");
    } finally {
      vi.unstubAllEnvs();
      await rm(root, { recursive: true, force: true });
      try {
        if (published) await sql`DELETE FROM navi_test_checkpoint_handoffs WHERE marker=${marker}`;
      } finally {
        await sql.end();
      }
    }
  },
  30000,
);
