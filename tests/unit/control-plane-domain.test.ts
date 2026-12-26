import { createHash, randomUUID } from "node:crypto";
import { expect, it, vi } from "vitest";
import { observe, resource } from "../../apps/control-plane/src/domain/sandbox.ts";
import { selectRuntime } from "../../apps/control-plane/src/domain/scheduling.ts";
import { executionSources } from "../../apps/control-plane/src/domain/sources.ts";
import { sameSubmission } from "../../apps/control-plane/src/domain/submission.ts";
import { workspaceVersion } from "../../apps/control-plane/src/domain/workspace.ts";
import type { FileInfo } from "../../packages/protocol/src/public.ts";

it("uses both load observations, skips full nodes and preserves tie order", () => {
  const a = { runtimeId: randomUUID(), active: 0, capacity: 2, target: null, endpoint: "http://a" };
  const b = { ...a, runtimeId: randomUUID(), active: 2, capacity: 4, endpoint: "http://b" };
  const load = new Map([[a.runtimeId, 1]]);
  expect(selectRuntime([a, b], load)).toBe(a);
  expect(selectRuntime([b, a], load)).toBe(b);
  load.set(a.runtimeId, 2);
  expect(selectRuntime([a, b], load)).toBe(b);
  expect(selectRuntime([a, { ...b, active: 4 }], load)).toBeUndefined();
});

const content = Buffer.from("hello");
const file: FileInfo = {
  id: randomUUID(),
  name: "a.txt",
  bytes: content.length,
  kind: "input",
  sha256: createHash("sha256").update(content).digest("hex"),
};
const artifact = { fileId: randomUUID(), baseId: randomUUID(), projectVersion: 1 };
it("accepts retries with new upload IDs but rejects reordered inputs and a changed base", () => {
  const other = { ...file, id: randomUUID(), name: "b.txt" };
  const data = {
    text: "edit",
    artifact,
    files: [file, other, { ...file, kind: "output" as const }],
  };
  expect(sameSubmission(data, "edit", [{ ...file, id: randomUUID() }, other], artifact)).toBe(true);
  expect(sameSubmission(data, "edit", [other, file], artifact)).toBe(false);
  expect(sameSubmission(data, "edit", [file, other], { ...artifact, projectVersion: 2 })).toBe(
    false,
  );
});

it("assembles exact model inputs through a session-scoped reader and rejects changed bytes", async () => {
  const original = { ...file, id: artifact.baseId, kind: "output" as const };
  const reader = {
    download: vi.fn(async (_id: string) => ({ name: file.name, data: content })),
    htmlHead: vi.fn(async () => original),
    project: vi.fn(async (_id: string, _version: number) => [original]),
  };
  const sources = await executionSources({ files: [file], artifact }, reader);
  expect(sources.files).toEqual([{ name: file.name, data: content.toString("base64") }]);
  expect(sources.projectSource).toEqual([{ name: file.name, content: "hello" }]);
  expect(reader.project).toHaveBeenCalledWith(artifact.fileId, 1);
  reader.download.mockResolvedValueOnce({ name: file.name, data: Buffer.from("other") });
  await expect(executionSources({ files: [], artifact }, reader)).rejects.toThrow(
    "Invalid project source",
  );
  reader.download.mockClear();
  await expect(
    executionSources(
      { files: [], artifact: { fileId: artifact.fileId, baseId: randomUUID() } },
      reader,
    ),
  ).rejects.toThrow("Invalid saved HTML version");
  expect(reader.download).not.toHaveBeenCalled();
});

it("keeps the last known compute time on lost contact and retains the writer warning", () => {
  const info = {
    id: "sb-demo",
    state: "running" as const,
    idleSeconds: 1800,
    retentionSeconds: 604800,
    startedAt: 100,
  };
  const saved = observe(null, info, 200, true);
  expect(resource(saved, 400, false, true, true)).toMatchObject({
    state: "unknown",
    activeMs: 100,
    unconfirmed: true,
  });
  expect(observe(saved, { ...info, state: "paused" }, 400, false)).toMatchObject({
    activeMs: 300,
    lastUsedAt: 200,
  });
});

it("changes the workspace revision on either a new checkpoint or a new publication", () => {
  const base = { sessionId: randomUUID(), workspaceVersion: null, workCheckpoint: null };
  const id = randomUUID();
  expect(
    new Set(
      [base, { ...base, workspaceVersion: id }, { ...base, workCheckpoint: id }].map(
        workspaceVersion,
      ),
    ).size,
  ).toBe(3);
});
