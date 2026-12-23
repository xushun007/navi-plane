import { prompt } from "@navi/protocol";
import Fastify from "fastify";
import { respond } from "./fake.ts";

const app = Fastify();
app.post("/execute", async (req, reply) => {
  if (req.headers.authorization !== `Bearer ${process.env.AGENT_TOKEN || "local-demo"}`)
    return reply.code(403).send();
  const parsed = prompt.safeParse(req.body);
  if (!parsed.success) return reply.code(400).send();
  return { answer: respond(parsed.data.text) };
});
await app.listen({ host: process.env.HOST || "127.0.0.1", port: 4312 });
