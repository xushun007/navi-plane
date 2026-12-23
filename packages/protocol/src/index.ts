import { z } from "zod";
export const prompt = z.object({ text: z.string().trim().min(1).max(1000) });
export const session = z.object({ id: z.uuid(), title: z.string() });
export const run = z.object({
  id: z.uuid(),
  sessionId: z.uuid(),
  text: z.string(),
  answer: z.string(),
  status: z.enum(["RUNNING", "SUCCEEDED", "FAILED", "CANCELLED"]),
  sequence: z.number().int(),
  started: z.number(),
  finished: z.number().nullable(),
});
export type Session = z.infer<typeof session>;
export type Run = z.infer<typeof run>;
export const result = z.object({ answer: z.string().min(1).max(2048) });
