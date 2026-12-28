import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { type E2BConfig, parseSandbox } from "../apps/agent-server/src/sandbox/config.ts";
import { checkE2B, createE2B } from "../apps/agent-server/src/sandbox/e2b.ts";
import { SandboxFailure } from "../apps/agent-server/src/sandbox/failure.ts";
import { cloudSession } from "../apps/agent-server/src/sandbox/session.ts";
import { systemdCommand } from "../apps/agent-server/src/sandbox/systemd.ts";
import { bashSession } from "../apps/agent-server/src/tools/bash/bash.ts";
import { readWorkFile } from "../apps/agent-server/src/workspace/work-file.ts";
import { serviceReply } from "../packages/protocol/src/public.ts";
import { verifyVolume } from "./volume-check.ts";

async function verifyStorage(config: E2BConfig) {
  const sessionId = randomUUID();
  const marker = randomUUID();
  const file = `/mnt/data/navi-check-${marker}`;
  for (const command of [
    `set -C; printf %s '${marker}' > '${file}'`,
    `test "$(cat '${file}')" = '${marker}' && rm -- '${file}'`,
  ]) {
    const guest = await createE2B(
      { ...config, idleSeconds: 300, allowInternet: false, allowedDomains: undefined },
      { sessionId, report: () => {} },
    );
    try {
      const result = await guest.run(command, {
        user: "user",
        cwd: "/",
        timeoutMs: 15000,
        limit: 4096,
        signal: AbortSignal.timeout(20000),
      });
      if (result.exitCode !== 0) throw new Error("Storage probe failed");
    } finally {
      await guest.close();
    }
  }
  console.log("AgenticFS 跨实例读写通过，测试文件已清理。");
}

async function verify(config: E2BConfig) {
  const cwd = await mkdtemp(join(tmpdir(), "navi-sandbox-check-"));
  try {
    const commands = [
      `set -eu
test "$(id -u)" != 0
test "$PWD" = /work
if env | grep -qE "^(SANDBOX_API_KEY|MODEL_API_KEY|E2B_API_KEY)="; then exit 1; fi
python3 -c 'from pathlib import Path; Path("answer.txt").write_text(str(int(Path("/input/value.txt").read_text())*7))'`,
      'test "$(cat answer.txt)" = 42 && printf restored > confirmed.txt',
    ];
    for (const [index, command] of commands.entries()) {
      const signal = AbortSignal.timeout(90000);
      const session = cloudSession(
        { ...config, allowInternet: false, allowedDomains: undefined, idleSeconds: 120 },
        signal,
      );
      try {
        const run = bashSession(
          cwd,
          [{ name: "value.txt", text: "6" }],
          signal,
          undefined,
          undefined,
          false,
          undefined,
          session,
        );
        const result = await run(command);
        if (result.exitCode !== 0) throw Error("Command failed");
        const [name, value] = index === 0 ? ["answer.txt", "42"] : ["confirmed.txt", "restored"];
        if ((await readWorkFile(cwd, name)) !== value) throw Error("Incorrect workspace");
        console.log(index === 0 ? "云端执行与文件回传通过" : "新实例恢复和再次写入通过");
      } finally {
        await session.close();
      }
    }
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}
async function verifyServices(config: E2BConfig) {
  const guest = cloudSession(
    {
      ...config,
      agenticFS: undefined,
      allowInternet: false,
      allowedDomains: undefined,
      idleSeconds: 120,
    },
    AbortSignal.timeout(90000),
  );
  const execute = async (command: string) => {
    const result = await guest.run(command, { files: [], directories: [] }, []);
    if (result.exitCode !== 0) throw Error("Service command failed");
    return result.stdout;
  };
  const inspect = async () => {
    const result = serviceReply.parse(JSON.parse(await execute(systemdCommand("list"))));
    const item =
      result.state === "ready" && result.services.find((service) => service.port === 5187);
    if (!item) throw Error("Missing service");
    return item;
  };
  try {
    await execute(
      "mkdir -p .navi/services && echo 'exec /usr/bin/python3 -u -m http.server 5187 --bind 127.0.0.1' > .navi/services/5187.sh",
    );
    const launch = async () => {
      await execute("navi-service start 5187");
      await execute(
        "curl --retry 4 --retry-connrefused --retry-delay 1 -fsS http://127.0.0.1:5187/ >/dev/null",
      );
      const current = await inspect();
      if (current.state !== "running" || !current.listening || !current.pid)
        throw Error("Listener missing");
      return current;
    };
    const old = await launch();
    const log = serviceReply.parse(JSON.parse(await execute(systemdCommand("logs", 5187))));
    if (log.state !== "logs" || !log.log.includes("GET /")) throw Error("Missing HTTP log");
    const stop = async () =>
      serviceReply.parse(JSON.parse(await execute(systemdCommand("stop", 5187, old.revision))));
    if ((await stop()).state !== "stopped" || (await inspect()).listening)
      throw Error("Stop failed");
    const next = await launch();
    if ((await stop()).state !== "conflict" || (await inspect()).revision !== next.revision)
      throw Error("Stale action accepted");
    console.log("服务启动、端口监听、日志、停止与旧版本冲突校验通过。");
  } finally {
    await guest.close();
  }
}

async function main() {
  const env = Object.keys(process.env).some((key) => key.startsWith("SANDBOX_"))
    ? process.env
    : parseEnv(await readFile(".local/cloud.env", "utf8"));
  const config = parseSandbox(env);
  if (!config) throw Error("Missing provider");
  const status = await checkE2B(config);
  if (status !== "ready") {
    process.exitCode = 1;
    console.error(
      status === "unauthorized"
        ? "认证失败，请检查 API Key、有效期及账号地域。"
        : "无法访问沙箱服务，请检查网络和地址。",
    );
    return;
  }
  console.log("沙箱列表读取成功，认证通过。");
  if (process.argv.includes("--services")) return verifyServices(config);
  if (process.argv.includes("--live")) {
    if (config.agenticFS && "volume" in config.agenticFS) await verifyVolume(config);
    else if (config.agenticFS) await verifyStorage(config);
    else await verify(config);
  }
}
main().catch((error) => {
  process.exitCode = 1;
  console.error(
    error instanceof SandboxFailure ? error.message : "沙箱检查未通过，请核对配置和模板。",
  );
});
