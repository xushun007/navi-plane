// Local monotonic times only. Do not subtract clocks on different hosts.
export class HarnessTiming {
  private readonly start = performance.now();
  private workspaceEnd = this.start;
  private restore = 0;
  private readyAt?: number;
  private firstAt?: number;

  workspaceReady() {
    this.workspaceEnd = performance.now();
  }

  restoredSince(start: number) {
    this.restore += performance.now() - start;
  }

  ready() {
    this.readyAt ??= performance.now();
    return {
      workspacePrepareMs: Math.round(this.workspaceEnd - this.start),
      contextRestoreMs: Math.round(this.restore),
      harnessInitMs: Math.round(Math.max(0, this.readyAt - this.workspaceEnd - this.restore)),
    };
  }

  // Observable SDK event, not a provider-side inference timer.
  firstEvent() {
    if (this.firstAt !== undefined || this.readyAt === undefined) return;
    this.firstAt = performance.now();
    return Math.round(this.firstAt - this.readyAt);
  }
}
