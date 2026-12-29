import { z } from "zod";
export const extractedTextLimit = 60000;
export const maxFiles = 5;
export const fileLimit = 5 * 1024 * 1024;
export const totalLimit = 10 * 1024 * 1024;
export const bodyLimit = 15 * 1024 * 1024;
export const extensions =
  "txt md markdown csv tsv log json jsonl yaml yml xml html css sql ts tsx js jsx mjs py java go rs c h cpp cs sh rb php kt swift vue pdf docx pptx xlsx png jpg jpeg webp".split(
    " ",
  );
export const fileName = z
  .string()
  .min(1)
  .max(128)
  .refine(
    (name) =>
      !/[\\/]/.test(name) &&
      !name.startsWith(".") &&
      Array.from(name).every((c) => c.charCodeAt(0) >= 32 && c.charCodeAt(0) !== 127),
  );
export const extension = (name: string) => name.slice(name.lastIndexOf(".") + 1).toLowerCase();
export function fileError(name: string, bytes: number) {
  if (
    !fileName.safeParse(name).success ||
    !name.includes(".") ||
    !extensions.includes(extension(name))
  )
    return "文件名或格式不受支持";
  if (!bytes || bytes > fileLimit) return "文件不能为空，单个文件最大 5 MB";
}
export const upload = z.object({
  name: fileName,
  data: z
    .string()
    .min(1)
    .max(Math.ceil(fileLimit / 3) * 4)
    .base64(),
});
export type Upload = z.infer<typeof upload>;
const inputReference = z.strictObject({ fileId: z.uuid().toLowerCase() });
export type SessionInput = Upload | z.infer<typeof inputReference>;
export const uploads = z
  .array(upload)
  .max(maxFiles)
  .refine((files) => {
    let total = 0;
    for (const file of files) {
      const bytes =
        (file.data.length * 3) / 4 -
        (file.data.endsWith("==") ? 2 : file.data.endsWith("=") ? 1 : 0);
      if (fileError(file.name, bytes)) return false;
      total += bytes;
    }
    return total <= totalLimit;
  });
export const sessionInputs = z
  .array(z.union([upload.strict(), inputReference]))
  .max(maxFiles)
  .refine((items) => uploads.safeParse(items.filter((item) => "data" in item)).success);
export const artifactRef = z.strictObject({
  fileId: z.uuid().toLowerCase(),
  baseId: z.uuid().toLowerCase(),
  projectVersion: z.number().int().positive().optional(),
});
export type ArtifactRef = z.infer<typeof artifactRef>;
export const fileInfo = z.object({
  originalId: z.uuid().optional(),
  id: z.uuid(),
  name: fileName,
  bytes: z.number().int().positive(),
  kind: z.enum(["input", "output"]),
  sha256: z.string().length(64),
});
export type FileInfo = z.infer<typeof fileInfo>;
export const artifact = z.object({
  name: fileName.refine(
    (name) =>
      name === name.trim() &&
      !name.endsWith(".") &&
      !/[<>:"|?*\p{Cs}\p{Cf}]/u.test(name) &&
      !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name) &&
      new TextEncoder().encode(name).length <= 255,
  ),
  content: z
    .string()
    .min(1)
    .max(128000)
    .refine((value) => !value.includes("\0") && !/\p{Cs}/u.test(value)),
});
export type Artifact = z.infer<typeof artifact>;
export const workChange = z.object({
  name: z
    .string()
    .min(1)
    .max(160)
    .refine(
      (path) =>
        path.split("/").every((part) => !!part && !part.startsWith(".")) &&
        !/[\\\p{Cc}\p{Cf}\p{Cs}]/u.test(path),
    ),
  kind: z.enum(["created", "modified", "deleted"]),
});
export const maxChangeNames = 8;
export const planTitle = z
  .string()
  .trim()
  .min(1)
  .max(240)
  .regex(/^[^\p{Cc}\p{Cf}\p{Cs}]+$/u);
export const step = z.object({
  approval: z
    .strictObject({
      status: z.enum(["pending", "approved", "denied", "expired"]),
      fields: z.array(z.string().regex(/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/)).max(64),
    })
    .optional(),
  planItem: planTitle.optional(),
  id: z.uuid(),
  environment: z
    .strictObject({
      stage: z.enum(["check", "prepare", "verify"]),
      state: z.enum(["running", "ready", "failed", "cancelled", "unknown"]),
      digest: z.hash("sha256"),
      instance: z
        .string()
        .regex(/^[a-f0-9]{16}$/)
        .optional(),
      baseCommit: z
        .string()
        .regex(/^[a-f0-9]{40}$/)
        .optional(),
    })
    .optional(),
  tool: z.enum([
    "environment",
    "extract",
    "save",
    "calculate",
    "bash",
    "review",
    "read",
    "edit",
    "skill",
    "resource",
    "mcp",
    "search",
  ]),
  status: z.enum(["running", "success", "failed"]),
  name: fileName.optional(),
  started: z.number().int().nonnegative().optional(),
  finished: z.number().int().nonnegative().optional(),
  phase: z.enum(["preparing", "executing"]).optional(),
  changes: z.array(workChange).max(maxChangeNames).optional(),
  changesTotal: z.number().int().nonnegative().optional(),
  command: z.string().max(2100).optional(),
  stdout: z.string().max(2100).optional(),
  stderr: z.string().max(1100).optional(),
  exitCode: z.number().int().optional(),
  characters: z.number().int().nonnegative().optional(),
});
export type Step = z.infer<typeof step>;

export const htmlEdit = z.strictObject({
  baseId: z.uuid(),
  content: artifact.shape.content.refine((value) => !/\p{Cs}/u.test(value) && !!value.trim()),
});
export const htmlVersions = z.array(fileInfo).min(1);
