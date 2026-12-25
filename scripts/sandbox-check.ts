import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { type E2BConfig, parseSandbox } from "../apps/agent-server/src/sandbox/config.ts";
import { checkE2B, createE2B } from "../apps/agent-server/src/sandbox/e2b.ts";
import { SandboxFailure } from "../apps/agent-server/src/sandbox/failure.ts";
import { cloudSession } from "../apps/agent-server/src/sandbox/session.ts";
import { bashSession } from "../apps/agent-server/src/tools/bash/bash.ts";
import { readWorkFile } from "../apps/agent-server/src/workspace/work-file.ts";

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
  if (process.argv.includes("--live")) {
    if (config.agenticFS) await verifyStorage(config);
    else await verify(config);
  }
}
main().catch((error) => {
  process.exitCode = 1;
  console.error(
    error instanceof SandboxFailure ? error.message : "沙箱检查未通过，请核对配置和模板。",
  );
});
