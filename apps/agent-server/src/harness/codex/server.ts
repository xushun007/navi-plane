import { execFile, spawn } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { z } from "zod";
import type { Provider } from "../../bootstrap/config.ts";

const binary = () => process.env.NAVI_CODEX_BIN || "codex";
export async function checkCodex() {
  const message = "Codex App Server requires codex-cli 0.180.0";
  const version = await promisify(execFile)(binary(), ["--version"], {
    env: { PATH: process.env.PATH },
    timeout: 10000,
  }).catch(() => {
    throw new Error(message);
  });
  if (version.stdout.trim() !== "codex-cli 0.180.0") throw new Error(message);
}

// Codex uses newline-delimited JSON-RPC without a jsonrpc property.
const packet = z.object({
  id: z.union([z.number(), z.string()]).optional(),
  method: z.string().optional(),
  params: z.unknown().optional(),
  result: z.unknown().optional(),
  error: z.unknown().optional(),
});
export async function appServer(
  home: string,
  cwd: string,
  provider: Provider,
  signal: AbortSignal,
) {
  const config = `model_provider = "navi"
model = ${JSON.stringify(provider.model)}
web_search = "disabled"
default_permissions = "navi"
[permissions.navi.filesystem]
":workspace_roots" = "read"
[permissions.navi.network]
enabled = false
[features]
shell_tool = false
shell_snapshot = false
unified_exec = false
hooks = false
plugins = false
multi_agent = false
goals = false
image_generation = false
[model_providers.navi]
name = "Navi"
base_url = ${JSON.stringify(provider.baseURL)}
wire_api = "responses"
env_key = "NAVI_RESPONSES_KEY"
request_max_retries = 0
stream_max_retries = 0
`;
  await writeFile(join(home, "config.toml"), config, { flag: "wx", mode: 0o600, signal });
  signal.throwIfAborted();
  const child = spawn(binary(), ["app-server"], {
    cwd,
    env: { PATH: process.env.PATH, HOME: home, CODEX_HOME: home, NAVI_RESPONSES_KEY: provider.key },
    stdio: ["pipe", "pipe", "ignore"],
  });
  let closed = false;
  const exit = new Promise<void>((resolve) =>
    child.once("close", () => {
      closed = true;
      resolve();
    }),
  );
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  child.once("error", () => lines.close());
  child.stdin.on("error", () => lines.close());
  child.stdout.on("error", () => lines.close());
  let seq = 0;
  const send = (message: object) => {
    if (!closed && child.stdin.writable) child.stdin.write(`${JSON.stringify(message)}\n`);
  };
  function request(method: string, params: object) {
    const id = ++seq;
    send({ id, method, params });
    return id;
  }
  let active: { threadId: string; turnId: string } | undefined;
  let deadline: NodeJS.Timeout | undefined;
  function stop() {
    if (closed || deadline) return;
    if (active && !child.stdin.destroyed) request("turn/interrupt", active);
    else child.kill();
    deadline = setTimeout(() => child.kill("SIGKILL"), 1500);
  }
  signal.addEventListener("abort", stop, { once: true });
  async function close() {
    signal.removeEventListener("abort", stop);
    if (!closed) {
      child.stdin.end();
      if (!deadline) deadline = setTimeout(() => child.kill("SIGKILL"), 1500);
    }
    await exit;
    clearTimeout(deadline);
    lines.close();
  }
  async function* messages() {
    for await (const line of lines) {
      signal.throwIfAborted();
      yield packet.parse(JSON.parse(line));
    }
    throw new Error("Codex App Server stopped");
  }
  return {
    send,
    request,
    messages,
    close,
    track(threadId: string, turnId: string) {
      active = { threadId, turnId };
    },
  };
}
