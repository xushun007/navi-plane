import { createLocalIdentity } from "./local.ts";

// HTTP admission and scheduled work must see the same account snapshot.
export const identityProvider = createLocalIdentity();
