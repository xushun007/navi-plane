import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  type E2BConfig,
  parseSandbox,
  sandboxScope,
} from "../apps/agent-server/src/sandbox/config.ts";
import { createE2B, manageE2B } from "../apps/agent-server/src/sandbox/e2b.ts";
import { SandboxFailure } from "../apps/agent-server/src/sandbox/failure.ts";
import { prepareGit } from "../apps/agent-server/src/sandbox/git.ts";
import { cloudSession, type Guest } from "../apps/agent-server/src/sandbox/session.ts";
import { bashSession } from "../apps/agent-server/src/tools/bash/bash.ts";
import { readWorkFile } from "../apps/agent-server/src/workspace/work-file.ts";
import { prepareWorkspace } from "../apps/agent-server/src/workspace/workspace.ts";

const marker = randomUUID();
const git = {
  repo: "https://github.com/octocat/Hello-World.git",
  branch: `verify/${marker}`,
  baseCommit: "7fd1a60b01f91b314f59955a4e4d4e80d8edf11d",
};
const actor = { tenantId: "workspace-check", ownerId: marker };
const partial = process.argv.includes("--checkpoint-only");
const probeGit = process.argv.includes("--probe-git");
class CheckFailure extends Error {}
function check(value: unknown, message: string): asserts value {
  if (!value) throw new CheckFailure(message);
}
function verifyGit(root: string, write: boolean) {
  const modify = write
    ? `printf '%s' '${marker}' >>README
printf '%s' '${marker}' >navi-untracked`
    : "";
  return `set -eu
cd '${root}/repo'
${modify}
test "$(git symbolic-ref --short HEAD)" = '${git.branch}'
test "$(git rev-parse HEAD)" = '${git.baseCommit}'
test "$(git remote get-url origin)" = '${git.repo}'
test "$(git status --porcelain)" = " M README
?? navi-untracked"
printf '%s' '${marker}' | cmp navi-untracked -
(git show HEAD:README; printf '%s' '${marker}') | cmp README -
`;
}

// A temporary checkout isolates GitHub connectivity from persistent storage.
async function probeCheckout(guest: Guest, signal: AbortSignal) {
  const root = `/tmp/navi-git-${marker}`;
  const result = await guest.run(
    `set -eu
mkdir -m 700 '${root}'
${prepareGit(git).replaceAll("/work", root)}
${verifyGit(root, true)}`,
    { signal, user: "user", cwd: "/", timeoutMs: 0, limit: 65536 },
  );
  console.log("临时工作树 Git 检出及修改校验退出码", result.exitCode);
  return result.exitCode === 0;
}

async function verify(
  config: E2BConfig,
  store: typeof import("../apps/control-plane/src/storage.ts"),
) {
  const target = {
    model: "workspace-check",
    ref: createHash("sha256").update(marker).digest("hex"),
    sandbox: true,
    cloud: {
      allowInternet: config.allowInternet,
      allowedDomains: config.allowedDomains,
      workRoot: config.agenticFS ? ("volume" as const) : undefined,
      storage: config.agenticFS ? ("agenticfs" as const) : undefined,
    },
  };
  const workspace = await store.createWorkspace(actor, target, partial ? undefined : git);
  check(workspace, "Workspace 创建失败");
  const session = await store.changeWorkspace(actor, workspace.id, "sessions");
  check(session && typeof session !== "string" && "title" in session, "Session 绑定失败");
  const sessionId = session.id;
  console.log("已创建独立 Workspace 并绑定 Session", workspace.id);
  console.log("本次测试 Session", sessionId);
  let previous: string | undefined;
  let probeOk = false;
  for (const first of [true, false]) {
    const saved = await store.getWorkspace(actor, sessionId);
    check(saved?.workspace?.id === workspace.id, "Workspace 身份发生变化");
    check(partial || saved.workspace.git?.branch === git.branch, "Git 绑定丢失");
    const signal = AbortSignal.timeout(180000);
    const work = await prepareWorkspace(
      { ...saved.ref, workCheckpoint: saved.ref.workCheckpoint ?? undefined },
      signal,
    );
    let guest: Guest | undefined;
    const cloud = cloudSession(
      config,
      signal,
      async (c, b) => {
        check(b?.sessionId === sessionId && !b.id, "拒绝复用已有沙箱");
        guest = await createE2B(c, b);
        return guest;
      },
      { sessionId, workspaceGit: saved.workspace.git, report: () => {} },
    );
    try {
      const original = Buffer.concat([Buffer.from([0, 255, 13, 10]), Buffer.from(marker)]);
      const hash = createHash("sha256").update(original).digest("hex");
      const run = bashSession(work.cwd, [], signal, undefined, undefined, false, undefined, cloud, [
        { name: "proof.csv", data: original.toString("base64") },
      ]);
      const command = `set -eu
test ! -w /input
test ! -w /input/proof.csv
printf '%s  /input/proof.csv\n' '${hash}' | sha256sum -c -
${first ? `printf '%s' '${marker}' > /work/proof.txt` : ""}
printf '%s' '${marker}' | cmp /work/proof.txt -
${partial ? "" : verifyGit("/work", first)}`;
      const result = await run(command);
      check(result.exitCode === 0, first ? "首次命令或 Git 检出失败" : "重建后文件或 Git 校验失败");
      console.log("只读 /input 原件 SHA-256 一致");
      const current = guest?.info?.id;
      check(current && current !== previous, "未确认新实例身份");
      previous = current;
      if (!partial) {
        check((await cloud.readText("/work/proof.txt")) === marker, "持久卷文件读取失败");
        check(!(await work.checkpoint()) && !saved.ref.workCheckpoint, "持久卷不应发布自动检查点");
      } else check((await readWorkFile(work.cwd, "proof.txt")) === marker, "检查点内容不匹配");
      if (first && partial) {
        const point = await work.checkpoint();
        check(point && !(await store.commitWorkspace(actor, saved.ref, point)), "检查点发布失败");
        console.log("已发布 /work 检查点");
        if (probeGit && guest) probeOk = await probeCheckout(guest, signal).catch(() => false);
      } else if (!first) {
        if (partial) check(saved.ref.workCheckpoint, "缺少已发布检查点");
        console.log("确认使用不同实例，/work 文件逐字节匹配");
        if (!partial) console.log("已核对原分支、HEAD、远端、已跟踪修改及未跟踪文件");
      }
    } finally {
      try {
        await cloud.close();
        const id = guest?.info?.id;
        if (id) {
          const request = { sessionId, id, target, sandboxScope: sandboxScope(config) };
          await manageE2B(config, { ...request, action: "destroy" });
          let released = false;
          for (let i = 0; i < 15; i++) {
            if ((await manageE2B(config, { ...request, action: "inspect" })).state === "released") {
              released = true;
              break;
            }
            await sleep(1000);
          }
          check(released, "无法确认沙箱释放，停止验收");
          console.log(
            "已确认本次实例释放",
            createHash("sha256").update(id).digest("hex").slice(0, 12),
          );
        }
      } finally {
        await work.discard();
      }
    }
  }
  const archived = await store.changeWorkspace(actor, workspace.id, "archive");
  check(
    archived &&
      typeof archived !== "string" &&
      "status" in archived &&
      archived.status === "archived",
    "测试 Workspace 归档未确认",
  );
  if (partial) console.log("仅检查点验收，未验证 AgenticFS 重挂载");
  check(!probeGit || probeOk, "临时 Git 工作树验收失败");
}
async function main() {
  check(
    process.argv.slice(2).every((arg) => ["--checkpoint-only", "--probe-git"].includes(arg)) &&
      (!probeGit || partial),
    "参数错误",
  );
  const database = process.env.NAVI_TEST_DATABASE_URL;
  check(database, "请使用独立的 NAVI_TEST_DATABASE_URL");
  const config = parseSandbox(process.env);
  check(config, "缺少云端配置");
  check(partial || config.agenticFS, "缺少 AgenticFS 配置，无法验收持久 Git 工作树");
  check(!partial || !config.agenticFS, "已有 AgenticFS，请使用完整验收模式");
  check(
    (partial && !probeGit) || config.allowInternet || config.allowedDomains?.includes("github.com"),
    "Git 验收需要已获准的 github.com 出网策略",
  );
  process.env.DATABASE_URL = database;
  const dir = await mkdtemp(join(tmpdir(), "navi-workspace-live-"));
  process.env.NAVI_DATA_DIR = dir;
  try {
    const store = await import("../apps/control-plane/src/storage.ts");
    try {
      await verify({ ...config, idleSeconds: 300 }, store);
    } finally {
      await store.closeStore();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
main().catch((error) => {
  console.error(
    error instanceof CheckFailure || error instanceof SandboxFailure
      ? error.message
      : "验收中断，请检查云端或数据库状态",
  );
  process.exitCode = 1;
});
