import { z } from "zod";
import { artifact, type FileInfo, fileInfo } from "./files.ts";

export function reactEntries(names: string[]) {
  const components = names.filter((name) => /\.[jt]sx$/i.test(name));
  const main = components.filter((name) => /^main\.[jt]sx$/i.test(name));
  if (main.length) return main;
  const app = components.filter((name) => /^app\.[jt]sx$/i.test(name));
  return app.length ? app : components;
}

export function webProject(files: FileInfo[], sessionId: string) {
  const project = files.filter(
    (f) => f.kind === "output" && /\.(html|css|js|jsx|tsx|ts|mjs|json)$/i.test(f.name),
  );
  const [react] = reactEntries(project.map((file) => file.name));
  const file =
    project.find((f) => f.name === react) ??
    project.find((f) => /^index\.html$/i.test(f.name)) ??
    project.find((f) => /\.html$/i.test(f.name));
  if (!file || (!react && !project.some((f) => /\.(css|m?js)$/i.test(f.name)))) return;
  return { file, href: `/v1/sessions/${sessionId}/files/${file.id}`, project };
}

export type WebProject = NonNullable<ReturnType<typeof webProject>>;

export const projectHistory = z.array(z.array(fileInfo).min(1).max(5)).min(1);
export const projectEdit = z.strictObject({
  baseVersion: z.number().int().positive(),
  files: z
    .array(artifact)
    .min(1)
    .max(5)
    .refine((rows) => new Set(rows.map((r) => r.name)).size === rows.length),
});
export type ProjectEdit = z.infer<typeof projectEdit>;

export const projectDecision = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("reject") }),
  z.strictObject({ action: z.literal("apply"), files: projectEdit.shape.files }),
]);
export type ProjectDecision = z.infer<typeof projectDecision>;
export const reviewState = z.discriminatedUnion("status", [
  z.object({ status: z.literal("pending") }),
  z.object({ status: z.literal("rejected") }),
  z.object({ status: z.literal("applied"), version: z.number().int().positive() }),
]);
export type ReviewState = z.infer<typeof reviewState>;
