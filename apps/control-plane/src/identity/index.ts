import { createLocalIdentity } from "./local.ts";

// HTTP, task admission and Run dispatch share one account source.
export const identityProvider = createLocalIdentity();
