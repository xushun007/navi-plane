import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { acknowledge, submissionKey } from "../../apps/web/src/features/chat/submission.ts";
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

it("changes keys for a project revision even when its entry file is unchanged", async () => {
  const id = randomUUID();
  const artifact = { fileId: randomUUID(), baseId: randomUUID() };
  const send = (projectVersion?: number) =>
    submissionKey(id, null, "修改", [], undefined, { ...artifact, projectVersion });
  const html = await send();
  const project = await send(1);
  expect(project).not.toBe(html);
  expect(await send(1)).toBe(project);
  const next = await send(2);
  expect(next).not.toBe(project);
  acknowledge(id, next);
});
