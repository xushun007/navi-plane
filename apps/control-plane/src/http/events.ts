import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import type { Identity as Principal } from "@navi/protocol/public";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  eventCursor,
  eventPage,
  eventPageSize,
  listenRuns,
  listenSteering,
} from "../infrastructure/postgres/events.ts";
import { notifySteering } from "../modules/runs/steering.ts";

const updates = new EventEmitter();
const cursor = z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().max(2147483647));

async function* replay(actor: Principal, id: string, after: number, signal: AbortSignal) {
  let dirty = true;
  let terminal = false;
  let wake: (() => void) | undefined;
  function notify() {
    dirty = true;
    wake?.();
  }
  // Subscribe before the first read so a commit during catch-up cannot be missed.
  updates.on(id, notify);
  signal.addEventListener("abort", notify);
  try {
    yield "retry: 1000\n\n";
    while (!signal.aborted) {
      dirty = false;
      const events = await eventPage(actor, id, after);
      for (const event of events) {
        if (signal.aborted) return;
        after = event.sequence;
        if ("run" in event && event.run.status !== "RUNNING") terminal = true;
        yield `id: ${after}\ndata: ${JSON.stringify(event)}\n\n`;
      }
      if (events.length === eventPageSize) continue;
      if (terminal || signal.aborted) return;
      if (dirty) continue;
      // A heartbeat also closes gaps following a LISTEN reconnect.
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 10000);
        wake = () => {
          clearTimeout(timer);
          resolve();
        };
      });
      wake = undefined;
      if (!dirty && !signal.aborted) yield ": keepalive\n\n";
    }
  } finally {
    updates.off(id, notify);
    signal.removeEventListener("abort", notify);
  }
}

export async function registerEvents(app: FastifyInstance) {
  const subscription = await listenRuns((id) => updates.emit(id));
  const steering = await listenSteering(notifySteering);
  app.addHook("onClose", async () => {
    await steering.unlisten();
    await subscription.unlisten();
  });
  app.get("/v1/runs/:id/events", async (req, reply) => {
    const { id } = z.object({ id: z.uuid() }).parse(req.params);
    const { after } = z.object({ after: z.string().optional() }).parse(req.query);
    const raw = req.headers["last-event-id"] ?? after;
    const last = raw === undefined ? -1 : cursor.parse(raw);
    const current = await eventCursor(req.principal, id);
    if (!current) return reply.code(404).send();
    if (last > current.sequence) return reply.code(400).send({ message: "事件序号超出范围" });
    if (last === current.sequence && current.status !== "RUNNING") return reply.code(204).send();
    if (reply.raw.destroyed) return;
    const controller = new AbortController();
    const stream = Readable.from(replay(req.principal, id, last, controller.signal), {
      objectMode: false,
    });
    reply.raw.once("close", () => {
      controller.abort();
      stream.destroy();
    });
    return reply
      .headers({
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "private, no-store, no-transform",
        "X-Accel-Buffering": "no",
      })
      .send(stream);
  });
}
