import { z } from "zod";
import { workspaceInfo } from "./workspace-model.ts";
export const workPath = z
  .string()
  .min(1)
  .max(506)
  .refine(
    (path) =>
      !/[\\\p{Cc}\p{Cs}\p{Cf}]/u.test(path) &&
      !/^[A-Za-z][A-Za-z0-9+.-]*:/.test(path) &&
      path.split("/").every((part) => part !== "" && part !== "." && part !== ".."),
  );
export const workVersion = z.string().regex(/^[0-9a-f]{64}$/);
export const workEntry = z.strictObject({
  path: workPath,
  kind: z.enum(["file", "directory"]),
  bytes: z.number().int().min(0).max(2097152),
  text: z.boolean(),
});
export const workEntries = z.array(workEntry).max(256);
export type WorkEntry = z.infer<typeof workEntry>;
export const workList = z.strictObject({
  workspace: workspaceInfo.optional(),
  version: workVersion,
  running: z.boolean(),
  entries: workEntries,
});
export type WorkList = z.infer<typeof workList>;
export const workRead = z.strictObject({ version: workVersion, path: workPath });
export const workEdit = workRead.extend({
  content: z
    .string()
    .max(2097152)
    .refine((v) => !v.includes("\0") && !/\p{Cs}/u.test(v)),
});

export const workChanges = z
  .array(
    z.strictObject({
      path: workPath,
      kind: z.enum(["added", "deleted", "modified"]),
      format: z.enum(["text", "binary", "large", "directory"]),
      lines: z
        .strictObject({ added: z.int().nonnegative(), deleted: z.int().nonnegative() })
        .nullable(),
    }),
  )
  .max(512);
export type WorkChange = z.infer<typeof workChanges>[number];
export const workComparison = z.strictObject({
  version: workVersion,
  running: z.boolean(),
  changes: workChanges,
});
export const workSources = z.strictObject({
  before: z.string().max(262144),
  after: z.string().max(262144),
});
export const workRestore = z.strictObject({
  version: workVersion,
  point: z.enum(["before", "after"]),
});
