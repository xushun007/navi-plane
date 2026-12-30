// Validate production settings before importing the database and running migrations.
import "./identity/index.ts";
import "./http/production.ts";
import { z } from "zod";
import { app } from "./http/app.ts";
import { identityProvider } from "./identity/index.ts";
import { work } from "./modules/scheduling/worker.ts";

const shutdown = new AbortController();
app.addHook("onClose", async () => shutdown.abort());
await app.listen({
  host: process.env.HOST || "127.0.0.1",
  port: z.coerce
    .number()
    .int()
    .min(1)
    .max(65535)
    .parse(process.env.CONTROL_PORT ?? 4311),
});
void work(shutdown.signal, app.log, (actor) => identityProvider.isEnabled(actor));
