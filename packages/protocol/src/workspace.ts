import { z } from "zod";
import { artifact } from "./files.ts";
import { workspaceInfo } from "./workspace-model.ts";
// Raw bytes in a checkpoint, before JSON and base64 encoding.
export const workspaceLimits = {
  maxEntries: 100000,
  maxBytes: 500 * 1024 * 1024,
  maxFileBytes: 2 * 1024 * 1024,
} as const;
// The local interpreter runs inside a small, isolated Node worker.
export const localWorkspaceLimits = {
  maxEntries: 2048,
  maxBytes: 16 * 1024 * 1024,
  maxFileBytes: 2 * 1024 * 1024,
} as const;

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
  bytes: z.number().int().min(0).max(workspaceLimits.maxFileBytes),
  text: z.boolean(),
});
export const workEntries = z.array(workEntry).max(workspaceLimits.maxEntries);
export type WorkEntry = z.infer<typeof workEntry>;
export const workList = z.strictObject({
  workspace: workspaceInfo.optional(),
  volumeState: z.enum(["live", "mounted", "offline", "snapshot", "unavailable"]).optional(),
  skipped: z.int().nonnegative().optional(),
  version: workVersion,
  running: z.boolean(),
  entries: workEntries,
});
export type WorkList = z.infer<typeof workList>;
export const workImport = z.strictObject({ version: workVersion, fileId: z.uuid() });
export const workUploadLimit = 128000;
export const workUpload = z.strictObject({
  version: workVersion,
  name: artifact.shape.name.refine(
    (name) => /\.(txt|csv|tsv|json)$/i.test(name) && workPath.safeParse(name).success,
  ),
  content: artifact.shape.content.refine(
    (text) => new TextEncoder().encode(text).length <= workUploadLimit,
  ),
});
export const workRead = z.strictObject({ version: workVersion, path: workPath });
export const workEdit = workRead.extend({
  content: z
    .string()
    .max(workspaceLimits.maxFileBytes)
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
  .max(2 * workspaceLimits.maxEntries);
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
