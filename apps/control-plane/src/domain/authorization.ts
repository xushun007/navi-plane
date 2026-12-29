import type { Identity } from "@navi/protocol/public";

// This tenant is shared by anonymous local requests. It cannot own inbound automation.
export const localTenant = "local";

export function canSubmitEvent(actor: Identity) {
  return actor.tenantId !== localTenant;
}
