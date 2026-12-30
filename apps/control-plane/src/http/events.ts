import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import type { RunEvent, TaskEvent } from "@navi/protocol/events";
import type { Identity } from "@navi/protocol/public";
import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import { notifySteering } from "../modules/runs/steering.ts";
import {
  eventCursor,
  eventPage,
  eventPageSize,
  listenRuns,
  listenSteering,
  listenTasks,
  taskEventCursor,
  taskEventPage,
} from "../storage.ts";
import { streamAccess } from "./stream-access.ts";

const updates = new EventEmitter();
const taskCursor = z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int());
const cursor = taskCursor.pipe(z.number().max(2147483647));

type ReadPage = (after: number) => Promise<(RunEvent | TaskEvent)[]>;
async function* replay(
  read: ReadPage,
  id: string,
  after: number,
  signal: AbortSignal,
  enabled: () => boolean,
) {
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
      const events = await read(after);
      for (const event of events) {
        if (signal.aborted || !enabled()) return;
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
  // Account streams have no terminal event. End them before Fastify waits
  // for open connections so subscribers can resume on another instance.
  const shutdown = new AbortController();
  app.addHook("preClose", async () => {
    shutdown.abort();
  });
  const subscription = await listenRuns((id) => updates.emit(id));
  const tasks = await listenTasks((key) => updates.emit(key));
  const steering = await listenSteering(notifySteering);
  app.addHook("onClose", async () => {
    await tasks.unlisten();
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
    return sendStream(shutdown.signal, req.principal, reply, id, last, (after) =>
      eventPage(req.principal, id, after),
    );
  });
  app.get("/v1/tasks/events/cursor", async (req, reply) => {
    reply.header("Cache-Control", "private, no-store");
    return { sequence: await taskEventCursor(req.principal) };
  });
  app.get("/v1/tasks/events", async (req, reply) => {
    const { after } = z.object({ after: z.string().optional() }).parse(req.query);
    const last = taskCursor.parse(req.headers["last-event-id"] ?? after ?? "0");
    if (last > (await taskEventCursor(req.principal)))
      return reply.code(400).send({ message: "事件序号超出范围" });
    const { tenantId, ownerId } = req.principal;
    return sendStream(
      shutdown.signal,
      req.principal,
      reply,
      JSON.stringify([tenantId, ownerId]),
      last,
      (after) => taskEventPage(req.principal, after),
    );
  });
}

function sendStream(
  shutdown: AbortSignal,
  actor: Identity,
  reply: FastifyReply,
  id: string,
  last: number,
  read: ReadPage,
) {
  if (reply.raw.destroyed) return;
  const controller = new AbortController();
  const access = streamAccess(actor, () => {
    controller.abort();
    reply.raw.destroy();
  });
  const stream = Readable.from(
    replay(read, id, last, AbortSignal.any([shutdown, controller.signal]), access.check),
    {
      objectMode: false,
    },
  );
  reply.raw.once("close", () => {
    access.dispose();
    controller.abort();
    stream.destroy();
  });
  return reply
    .headers({
      Connection: "close",
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "private, no-store, no-transform",
      "X-Accel-Buffering": "no",
    })
    .send(stream);
}
