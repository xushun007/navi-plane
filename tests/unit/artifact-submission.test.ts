import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { acknowledge, submissionKey } from "../../apps/web/src/submission.ts";
import type { ArtifactRef } from "../../packages/protocol/src/index.ts";

it("keeps idempotency scoped to both the original HTML and its saved revision", async () => {
  const session = randomUUID();
  const artifact = { fileId: randomUUID(), baseId: randomUUID() };
  const key = (ref?: ArtifactRef) => submissionKey(session, null, "修改", [], undefined, ref);
  const initial = await key(artifact);
  expect(await key({ ...artifact })).toBe(initial);
  const next = { ...artifact, baseId: randomUUID() };
  const revision = await key(next);
  expect(revision).not.toBe(initial);
  const other = await key({ ...next, fileId: randomUUID() });
  expect(other).not.toBe(revision);
  const plain = await key();
  expect(plain).not.toBe(other);
  acknowledge(session, plain);
});
