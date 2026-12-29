import { identity, type Identity as Principal } from "@navi/protocol/public";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { IdentityProvider } from "../identity/provider.ts";

declare module "fastify" {
  interface FastifyRequest {
    principal: Principal;
  }
}

function isCrossOriginWrite(req: FastifyRequest) {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return false;
  const site = req.headers["sec-fetch-site"];
  if (site && site !== "same-origin" && site !== "none") return true;
  const origin = req.headers.origin;
  return origin !== undefined && origin !== `${req.protocol}://${req.host}`;
}

export function installIdentity(app: FastifyInstance, provider: IdentityProvider) {
  app.decorateRequest("principal");
  app.addHook("onSend", async (_req, reply, payload) => {
    reply.header("Cache-Control", "private, no-store, no-transform");
    return payload;
  });
  app.addHook("onRequest", async (req, reply) => {
    if (isCrossOriginWrite(req)) return reply.code(403).send({ code: "CROSS_ORIGIN" });
    try {
      const actor = identity.safeParse(await provider.authenticate(req.headers.authorization));
      if (actor.success && provider.isEnabled(actor.data)) {
        req.principal = Object.freeze(actor.data);
        return;
      }
    } catch {
      return reply.code(503).send({ code: "IDENTITY_UNAVAILABLE" });
    }
    if (provider.challenge) reply.header("WWW-Authenticate", provider.challenge);
    return reply.code(401).send({ code: "UNAUTHORIZED" });
  });
}
