import { previewEndpoint } from "@navi/protocol/internal";
import { previewRequest } from "@navi/protocol/public";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { candidatesFor, headers } from "../modules/scheduling/registry.ts";
import { readSandbox } from "../storage.ts";
import { agentStream, previewGateway } from "./preview-gateway.ts";

export function registerPreview(app: FastifyInstance) {
  const live = process.env.NAVI_PREVIEW === "1" ? previewGateway() : undefined;
  if (live) {
    app.addHook("onReady", async () => {
      await live.gateway.listen({ host: "127.0.0.1", port: 4321 });
    });
    app.addHook("onClose", async () => live.gateway.close());
  }
  app.post("/v1/sessions/:id/preview", async (req, reply) => {
    reply.header("Cache-Control", "no-store");
    const origin = req.headers.origin;
    if (
      !live ||
      !origin ||
      origin !== `http://${req.host}` ||
      !/^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin)
    )
      return { state: "disabled" };
    const { id: sessionId } = z.object({ id: z.uuid() }).parse(req.params);
    const request = previewRequest.parse(req.body);
    const actor = req.principal;
    const row = await readSandbox(actor, sessionId);
    if (!row) return reply.code(404).send();
    const { target, saved } = row;
    if (!saved || saved.state === "released") return { state: "idle" };
    if (saved.state === "paused") return { state: "paused" };
    if (!saved.sandboxScope) return { state: "unavailable" };
    const valid = async () => {
      const binding = (await readSandbox(actor, sessionId))?.saved;
      return (
        binding?.id === saved.id &&
        binding.sandboxScope === saved.sandboxScope &&
        binding.state === "running"
      );
    };
    const lookup = {
      sessionId: row.workspaceKey,
      id: saved.id,
      sandboxScope: saved.sandboxScope,
      target,
      ...request,
    };
    for (const node of await candidatesFor(target, saved.sandboxScope)) {
      try {
        const res = await fetch(`${node.endpoint}/preview`, {
          method: "POST",
          headers,
          body: JSON.stringify(lookup),
          signal: AbortSignal.timeout(12000),
          redirect: "error",
        });
        if (!res.ok) {
          await res.body?.cancel();
          continue;
        }
        const result = previewEndpoint.parse(await res.json());
        if (result.state === "unavailable") continue;
        if (result.state !== "ready") return result;
        if ((request.port && request.port !== result.port) || !(await valid())) break;
        const url = new URL("/preview/socket", node.endpoint);
        url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
        const selection = Buffer.from(JSON.stringify({ ...lookup, port: result.port })).toString(
          "base64url",
        );
        return {
          ...result,
          ...live.issue({
            appPort: result.port,
            origin,
            valid,
            connect: () =>
              agentStream(url, {
                Authorization: headers.Authorization,
                "x-navi-preview": selection,
              }),
          }),
        };
      } catch {
        /* Another runtime may own the sandbox. */
      }
    }
    return { state: "unavailable" };
  });
}
