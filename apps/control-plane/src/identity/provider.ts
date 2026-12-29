import type { Identity } from "@navi/protocol/public";

export const localPrincipal: Identity = Object.freeze({ tenantId: "local", ownerId: "local" });

export interface IdentityProvider {
  readonly challenge?: string;
  authenticate(authorization: string | undefined): Promise<Identity | undefined>;
  // Also called inside the task admission transaction. No network I/O.
  isEnabled(actor: Identity): boolean;
}
