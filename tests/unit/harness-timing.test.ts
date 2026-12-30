import { expect, it, vi } from "vitest";
import { HarnessTiming } from "../../apps/agent-server/src/harness/timing.ts";

it("excludes history work from initialization and only records the first event", () => {
  let now = 100;
  const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
  try {
    const timing = new HarnessTiming();
    expect(timing.firstEvent()).toBeUndefined();
    now = 110;
    timing.workspaceReady();
    now = 127;
    timing.restoredSince(120);
    now = 145;
    timing.restoredSince(142);
    now = 150;
    expect(timing.ready()).toEqual({
      workspacePrepareMs: 10,
      harnessInitMs: 30,
      contextRestoreMs: 10,
    });
    now = 250;
    expect(timing.firstEvent()).toBe(100);
    now = 450;
    expect(timing.firstEvent()).toBeUndefined();
  } finally {
    clock.mockRestore();
  }
});
