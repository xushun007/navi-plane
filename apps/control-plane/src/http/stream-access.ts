import type { Identity } from "@navi/protocol/public";
import { identityProvider } from "../identity/index.ts";

// A revoked connection cannot become valid again. Check active frames inline
// and idle connections independently of database reads and socket backpressure.
export function streamAccess(actor: Identity, revoke: () => void) {
  let revoked = false;
  function check() {
    if (revoked) return false;
    try {
      if (identityProvider.isEnabled(actor)) return true;
    } catch {
      // An unavailable identity source cannot authorize a live stream.
    }
    revoked = true;
    clearInterval(timer);
    revoke();
    return false;
  }
  const timer = setInterval(check, 5000).unref();
  return { check, dispose: () => clearInterval(timer) };
}
