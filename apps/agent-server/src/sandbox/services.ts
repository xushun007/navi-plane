import { createHash } from "node:crypto";
import type { ServiceRequest } from "@navi/protocol/internal";
import { type ServiceReply, serviceReply } from "@navi/protocol/public";
import { displayText } from "../tools/display-text.ts";
import { openWorkState } from "../workspace/workspace.ts";
import { type E2BConfig, volumeBacked } from "./config.ts";
import { adapter, connectTerminal, previewGuest } from "./e2b.ts";
import { systemdCommand } from "./systemd.ts";

export function serviceLog(text: string) {
  if (/(?:BEGIN|END) .*PRIVATE KEY/.test(text)) return "[已隐藏可能包含凭据的内容]";
  return text
    .split("\n")
    .slice(-81)
    .map((line) => displayText(line.replace(/\?[^\s"]+/g, "?[已隐藏]"), 512))
    .join("\n")
    .slice(-16384);
}

export async function manageService(
  config: E2BConfig,
  request: ServiceRequest,
): Promise<ServiceReply> {
  const { command, sessionId, id } = request;
  const mutate = command.action === "start" || command.action === "stop";
  let dispatched = false;
  try {
    let digest: string | undefined;
    if (command.action === "start" && !volumeBacked(config)) {
      const work = await openWorkState({
        action: "list",
        sessionId,
        workspaceVersion: request.workspaceVersion,
        workCheckpoint: request.workCheckpoint,
      });
      const file = work?.state.files.find(
        ([name]) => name === `/work/.navi/services/${command.port}.sh`,
      );
      if (!file) return { state: "conflict" };
      digest = createHash("sha256").update(Buffer.from(file[1], "base64")).digest("hex");
    }
    const guest = mutate
      ? adapter(await connectTerminal(config, sessionId, id), undefined, true, config)
      : await previewGuest(config, sessionId, id);
    if (!guest || typeof guest === "string") return { state: "unavailable" };
    const script = systemdCommand(
      command.action,
      "port" in command ? command.port : undefined,
      "revision" in command ? command.revision : undefined,
      digest,
    );
    dispatched = true;
    const output = await guest.run(script, {
      cwd: "/",
      user: "user",
      limit: 262144,
      timeoutMs: 16000,
      signal: AbortSignal.timeout(18000),
    });
    if (output.exitCode !== 0) throw Error("Service manager failed");
    const result = serviceReply.parse(JSON.parse(output.stdout));
    if (result.state === "logs") return { state: "logs", log: serviceLog(result.log) };
    return result;
  } catch {
    return { state: dispatched && mutate ? "unknown" : "unavailable" };
  }
}
