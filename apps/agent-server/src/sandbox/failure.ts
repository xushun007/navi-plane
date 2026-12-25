type Reason = "auth" | "provider_busy" | "capacity" | "create" | "restore" | "execute" | "capture";
export class SandboxFailure extends Error {
  constructor(readonly reason: Reason) {
    super(
      `Cloud sandbox failure: ${reason}. No workspace changes committed. Do not automatically repeat commands.`,
    );
  }
}
