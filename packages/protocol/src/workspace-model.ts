import { z } from "zod";
import type { Target } from "./public.ts";

export const scheduledImpact = z.strictObject({
  count: z.int().positive(),
  earliest: z.int(),
});
export type ScheduledImpact = z.infer<typeof scheduledImpact>;

export const workspaceGit = z.strictObject({
  repo: z
    .string()
    .regex(/^https:\/\/github\.com\/[a-zA-Z0-9-]{1,39}\/[a-zA-Z0-9_.-]{1,100}$/)
    .refine(
      (value) => ![".", "..", ".git", "..git", "...git"].includes(value.split("/").at(-1) ?? ""),
    ),
  branch: z
    .string()
    .regex(/^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,127}$/)
    .refine(
      (value) =>
        value !== "HEAD" &&
        !value.includes("..") &&
        !value.endsWith(".") &&
        value.split("/").every((part) => part && !part.startsWith(".") && !part.endsWith(".lock")),
    ),
  baseCommit: z.string().regex(/^[a-f0-9]{40}$/),
});
export type WorkspaceGit = z.infer<typeof workspaceGit>;
export const workspaceInfo = z.strictObject({
  id: z.uuid(),
  status: z.enum(["active", "archived"]),
  git: workspaceGit.optional(),
  workRoot: z.literal("volume").optional(),
  storage: z.literal("agenticfs").optional(),
  gitEligible: z.boolean(),
  sessionId: z.uuid().optional(),
  ref: z.string().length(64).optional(),
});
export type WorkspaceInfo = z.infer<typeof workspaceInfo>;
export function gitEligible(target: Target) {
  return !!(
    target?.cloud?.storage === "agenticfs" &&
    (target.agent ? target.agent.tools.includes("bash") : target.sandbox) &&
    (target.cloud.allowInternet || target.cloud.allowedDomains?.includes("github.com"))
  );
}
