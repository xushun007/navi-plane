import type { Readable } from "node:stream";
import type { FastifyInstance } from "fastify";
import { z } from "zod";

export function installDrain(app: FastifyInstance) {
  const graceMs = z.coerce
    .number()
    .int()
    .min(1)
    .max(180000)
    .parse(process.env.AGENT_DRAIN_MS ?? 180000);
  const active = new Set<AbortController>();
  let draining = false;
  let closing = false;

  function close() {
    if (closing) return;
    closing = true;
    void app.close().catch(() => {
      app.log.error("runtime.close_failed");
      process.exitCode = 1;
    });
  }

  function drain() {
    if (draining) return;
    draining = true;
    app.log.info({ active: active.size, graceMs }, "runtime.draining");

    // Keep the deadline armed even while Fastify flushes outstanding HTTP responses.
    setTimeout(() => {
      if (active.size) app.log.warn({ active: active.size }, "runtime.drain_timeout");
      for (const controller of active) controller.abort();
      close();
      app.server.closeAllConnections();
    }, graceMs).unref();
    // Bound shutdown if SDK cleanup or a transport ignores cancellation.
    setTimeout(() => process.exit(1), graceMs + 10000).unref();

    if (!active.size) close();
  }

  process.on("SIGINT", drain);
  process.on("SIGTERM", drain);
  // Check after body parsing too, including requests that started before the signal.
  app.addHook("preHandler", async (_req, reply) => {
    if (draining) return reply.code(503).send({ code: "RUNTIME_DRAINING" });
  });

  return {
    get size() {
      return active.size;
    },
    track(controller: AbortController, stream: Readable) {
      active.add(controller);
      stream.once("close", () => {
        active.delete(controller);
        if (draining && !active.size) close();
      });
    },
  };
}
