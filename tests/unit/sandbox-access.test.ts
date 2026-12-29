import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import type { SandboxAccess } from "../../apps/agent-server/src/sandbox/access.ts";
import { manageService } from "../../apps/agent-server/src/sandbox/services.ts";
import { importVolumeFile } from "../../apps/agent-server/src/sandbox/volume-import.ts";
import { serviceRequest, volumeImport } from "../../packages/protocol/src/internal.ts";

const revision = "a".repeat(64);
const bound = {
  sandboxScope: revision,
  sessionId: "8d085457-aea4-4a94-92ba-01e51a384f26",
  id: "sb-test",
  target: { model: "model", ref: revision, sandbox: true, cloud: { allowInternet: false } },
};
const service = (action: "list" | "stop") =>
  serviceRequest.parse({
    ...bound,
    workspaceVersion: null,
    workCheckpoint: null,
    command: { action, id: bound.id, ...(action === "stop" ? { revision, port: 5173 } : {}) },
  });

it("does not reconnect for reads or retry a disconnected service mutation", async () => {
  const run = vi.fn().mockRejectedValue(Error("lost reply"));
  const access = {
    lookup: vi.fn(async () => "paused" as const),
    connectService: vi.fn(async () => ({ run })),
  } satisfies SandboxAccess;
  expect(await manageService(access, service("list"))).toEqual({ state: "unavailable" });
  expect(access.lookup).toHaveBeenCalledExactlyOnceWith(bound.sessionId, bound.id);
  expect(access.connectService).not.toHaveBeenCalled();
  expect(await manageService(access, service("stop"))).toEqual({ state: "unknown" });
  expect(access.connectService).toHaveBeenCalledExactlyOnceWith(bound.sessionId, bound.id);
  expect(run).toHaveBeenCalledOnce();
});

it("rechecks the existing connection before import and never repeats an uncertain write", async () => {
  const write = vi.fn(async () => {
    throw Error("lost reply");
  });
  const stop = vi.fn(async () => {});
  const stream = vi.fn(async () => ({ write, stop, wait: vi.fn() }));
  const run = vi.fn(async () => ({
    stdout: JSON.stringify({ state: "list", entries: [], revision, skipped: 0 }),
    stderr: "",
    exitCode: 0,
  }));
  const lookup = vi.fn<SandboxAccess["lookup"]>(async () => ({ stream, run }));
  const access = { lookup, volume: { storage: { volume: "test" }, root: "/work" as const } };
  const input = volumeImport.parse({
    ...bound,
    version: createHash("sha256").update(`${bound.id}:${revision}`).digest("hex"),
    file: { name: "one.txt", content: "one" },
  });
  expect(await importVolumeFile(access, { ...input, version: revision })).toBe("stale");
  lookup.mockResolvedValueOnce({ stream, run }).mockResolvedValueOnce("paused");
  expect(await importVolumeFile(access, input)).toBe("unavailable");
  expect(stream).not.toHaveBeenCalled();
  expect(await importVolumeFile(access, input)).toBe("unknown");
  expect(stream).toHaveBeenCalledOnce();
  expect(write).toHaveBeenCalledOnce();
  expect(stop).toHaveBeenCalledOnce();
});
