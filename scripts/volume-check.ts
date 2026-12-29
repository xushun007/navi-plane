import { createHash, randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { type E2BConfig, sandboxScope } from "../apps/agent-server/src/sandbox/config.ts";
import { createE2B, e2bAccess, manageE2B } from "../apps/agent-server/src/sandbox/e2b.ts";
import { cloudSession } from "../apps/agent-server/src/sandbox/session.ts";
import { browseVolume } from "../apps/agent-server/src/sandbox/volume-files.ts";

export function volumeCommands(marker: string) {
  if (!/^[a-f0-9-]{36}$/.test(marker)) throw Error("Invalid test marker");
  const dir = `/work/navi-check-${marker}`;
  const prefix = `set -eu
umask 077
export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null
test "$(id -u)" != 0
test ! -x /mnt/navi
test ! -L '${dir}'`;
  const digest = createHash("sha256").update(marker).digest("hex");
  const verify = `cd '${dir}/repo'
test "$(git symbolic-ref --short HEAD)" = 'verify/${marker}'
test "$(git rev-parse HEAD)" = "$(cat ../head)"
test "$(git status --porcelain)" = " M tracked
?? untracked"
test "$(git show HEAD:tracked)" = original
printf '%s  %s\\n' '${digest}' tracked '${digest}' untracked | sha256sum -c -`;
  return [
    `${prefix}
mkdir '${dir}'
cd '${dir}'
git init -q --template= source
printf original >source/tracked
git -C source add tracked
git -C source -c user.name=Test -c user.email=test@example.invalid commit -qm baseline
git -C source rev-parse HEAD >head
git -C source worktree add -qb 'verify/${marker}' ../repo HEAD
printf %s '${marker}' >repo/tracked
printf %s '${marker}' >repo/untracked
${verify}`,
    `${prefix}
${verify}
cd /
rm -rf -- '${dir}'`,
  ];
}

// Never mount the same workspace on a replacement until destruction is confirmed.
export async function verifyVolume(config: E2BConfig) {
  const sessionId = randomUUID();
  console.log("本次验收 Session", sessionId);
  let previous: string | undefined;
  const marker = randomUUID();
  for (const command of volumeCommands(marker)) {
    const guest = await createE2B(
      { ...config, idleSeconds: 300, allowInternet: false, allowedDomains: undefined },
      { sessionId, report: () => {} },
    );
    const id = guest.info?.id;
    const session = cloudSession(
      { ...config, idleSeconds: 300 },
      AbortSignal.timeout(80000),
      async () => guest,
      { sessionId, report: () => {} },
    );
    const stale = { files: [["/work/stale.txt", "b2xk"] as [string, string]], directories: [] };
    try {
      if (!id || id === previous) throw Error("Missing fresh sandbox identity");
      if (previous) {
        const path = `navi-check-${marker}/repo/untracked`;
        const access = e2bAccess(config);
        const list = await browseVolume(access, { sessionId, id });
        const file = await browseVolume(access, { sessionId, id, path });
        if (
          list.state !== "list" ||
          !list.entries.some((entry) => entry.path === path) ||
          file.state !== "file" ||
          file.revision !== list.revision ||
          Buffer.from(file.content, "base64").toString() !== marker
        )
          throw Error("Volume browser failed");
        console.log("工作区持久卷目录和未跟踪文件读取通过。");
      }
      const result = await session.run(
        `set -eu
test "$PWD" = /work
test ! -e /work/stale.txt
test "$(cat /input/proof.txt)" = '${marker}'
${command}`,
        stale,
        [["proof.txt", marker]],
      );
      if (!previous && result.exitCode === 0) {
        const source = await session.readText(`/work/navi-check-${marker}/repo/untracked`);
        if (source !== marker) throw Error("Workspace artifact source mismatch");
        const again = await session.run("test ! -e /work/stale.txt", stale, []);
        if (again.exitCode !== 0 || again.state.files.length) throw Error("Unexpected checkpoint");
      }
      if (result.exitCode !== 0) throw Error("Storage verification failed");
      console.log(
        previous
          ? "重建后分支、提交、修改和 SHA-256 匹配，测试文件已清理。"
          : "首次写入及工作树校验通过。",
      );
      previous = id;
    } finally {
      await session.close();
      if (!id) await guest.close();
      else {
        await release(config, sessionId, id);
      }
    }
  }
}

async function release(config: E2BConfig, sessionId: string, id: string) {
  const target = {
    model: "volume-check",
    ref: "0".repeat(64),
    sandbox: true,
    cloud: { workRoot: "volume" as const, storage: "agenticfs" as const, allowInternet: false },
  };
  const request = { sessionId, id, target, sandboxScope: sandboxScope(config) };
  await manageE2B(config, { ...request, action: "destroy" });
  let released = false;
  for (let i = 0; i < 15 && !released; i++) {
    if (i) await sleep(1000);
    released = (await manageE2B(config, { ...request, action: "inspect" })).state === "released";
  }
  if (!released) throw Error("Release unconfirmed");
  console.log("已确认释放本次测试实例。");
}
