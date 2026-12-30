import { z } from "zod";

const plainText = z
  .string()
  .trim()
  .refine((value) => !value.includes("\0"));
const resourceUrl = plainText.max(512).refine((url) => {
  if (!/^https:\/\/[^/]/i.test(url) || /[\s?#@\\]/.test(url) || !URL.canParse(url)) return false;
  const parsed = new URL(url);
  return !parsed.username && !parsed.password;
});
export const projectInput = z.strictObject({
  name: plainText
    .min(1)
    .max(80)
    .regex(/^[^\r\n]+$/),
  description: plainText.max(2000),
  resources: z
    .array(
      z.strictObject({
        kind: z.enum(["repository", "document"]),
        url: resourceUrl,
      }),
    )
    .max(8),
});
export const projectRecord = projectInput.extend({ id: z.uuid() });
export type ProjectInput = z.infer<typeof projectInput>;
export type ProjectRecord = z.infer<typeof projectRecord>;
