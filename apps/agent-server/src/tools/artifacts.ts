import { type Artifact, artifact, maxFiles } from "@navi/protocol/public";
import { z } from "zod";
import { readWorkFile } from "../workspace/work-file.ts";
import { defineTool, type ToolGroup } from "./definition.ts";

export const saveName = "navi.save_file";
const message = (text: string, isError = false) => ({
  isError,
  content: [{ type: "text" as const, text }],
});

export function fileTool(
  signal: AbortSignal,
  workspace?: string | ((path: string) => Promise<string>),
) {
  const files: Artifact[] = [];
  const description = [
    "Stage one downloadable UTF-8 text file. This only publishes an artifact and never writes into /work. HTML, CSS, JS, TS, Python, JSON, Markdown and other text extensions are supported. Use a plain filename, no directories. Up to 5 distinct names per run, 128000 characters each.",
    workspace
      ? "Supply exactly one of content or sourcePath. To publish an existing sandbox file without resending it, set sourcePath to its /work path."
      : "Provide the full content.",
  ].join(" ");
  async function stage({
    name,
    content,
    sourcePath,
  }: {
    name: string;
    content?: string;
    sourcePath?: string;
  }) {
    if (signal.aborted) return message("Run cancelled.", true);
    if (!artifact.shape.name.safeParse(name).success)
      return message(
        "Invalid name. Use a plain filename without paths or reserved characters.",
        true,
      );
    if ((content === undefined) === (sourcePath === undefined))
      return message("Supply exactly one file source.", true);
    if (sourcePath !== undefined) {
      if (!workspace) return message("This agent cannot access sandbox files.", true);
      try {
        content =
          typeof workspace === "function"
            ? await workspace(sourcePath)
            : await readWorkFile(workspace, sourcePath);
      } catch {
        return message(
          "Cannot read a UTF-8 file from /work. Check the path and size. For a live workspace, use Bash to connect first.",
          true,
        );
      }
    }
    const parsed = artifact.safeParse({ name, content });
    if (!parsed.success)
      return message(
        "Content must be nonempty UTF-8 text up to 128000 characters without NUL bytes.",
        true,
      );
    // Check quota and uniqueness after the asynchronous read, just before staging.
    if (signal.aborted) return message("Run cancelled.", true);
    const prior = files.find(
      (file) => file.name.normalize("NFC").toLowerCase() === name.normalize("NFC").toLowerCase(),
    );
    if (prior)
      return prior.name === name && prior.content === content
        ? message("Already staged. Do not save this file again.")
        : message("Duplicate filename. A different file is already staged under this name.", true);
    if (files.length >= maxFiles) return message("File limit reached. Finish this reply.", true);
    files.push(parsed.data);
    return message(
      "File staged. It will be published when this turn completes. Do not save it again.",
    );
  }
  const name = z.string().describe("Plain filename, for example index.html, style.css or app.js");
  const content = z.string();
  const save = workspace
    ? defineTool(
        "save_file",
        description,
        {
          name,
          content: content.optional(),
          sourcePath: z.string().optional().describe("Existing /work file instead of content"),
        },
        stage,
      )
    : defineTool("save_file", description, { name, content }, stage);
  const group: ToolGroup = { name: "navi", tools: [save] };
  return { group, files, stage };
}
