type Reason =
  | "environment"
  | "environment_unknown"
  | "mount_missing"
  | "mount_denied"
  | "mount_isolation"
  | "auth"
  | "provider_busy"
  | "capacity"
  | "create"
  | "restore"
  | "execute"
  | "capture";
export class SandboxFailure extends Error {
  constructor(readonly reason: Reason) {
    super(
      `Cloud sandbox failure: ${reason}. Check workspace contents. Previously written files may persist. Do not automatically repeat commands.`,
    );
  }
}
