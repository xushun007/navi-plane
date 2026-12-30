import type { Identity } from "@navi/protocol/public";
import { localTenant } from "../domain/authorization.ts";

export const localPrincipal: Identity = Object.freeze({ tenantId: localTenant, ownerId: "local" });

export interface IdentityProvider {
  readonly challenge?: string;
  authenticate(authorization: string | undefined): Promise<Identity | undefined>;
  // Also called inside task admission and Run dispatch transactions. No network I/O.
  isEnabled(actor: Identity): boolean;
  // No grant by default, including on anonymous local installations.
  canManageRuntimes?(actor: Identity): boolean;
}
