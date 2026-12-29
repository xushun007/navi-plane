import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  type E2BConfig,
  parseSandbox,
  sandboxScope,
} from "../apps/agent-server/src/sandbox/config.ts";
import { checkE2B, createE2B, manageE2B } from "../apps/agent-server/src/sandbox/e2b.ts";
import { SandboxFailure } from "../apps/agent-server/src/sandbox/failure.ts";
import { prepareGit } from "../apps/agent-server/src/sandbox/git.ts";
import { cloudSession, type Guest } from "../apps/agent-server/src/sandbox/session.ts";
import { bashSession } from "../apps/agent-server/src/tools/bash/bash.ts";
import { readWorkFile } from "../apps/agent-server/src/workspace/work-file.ts";
import { checkedEntry, prepareWorkspace } from "../apps/agent-server/src/workspace/workspace.ts";
import {
  checkpointBinding,
  checkpointMatches,
  claimCheckpoint,
  isForeignCheckpoint,
  proveTranscript,
  publishCheckpoint,
} from "./workspace-checkpoint.ts";
import {
  claimHandoff,
  fingerprint,
  handoffRef,
  publishHandoff,
  verifyGit,
} from "./workspace-handoff.ts";

const args = process.argv.slice(2);
const checkpoint = ["--handoff-checkpoint", "--resume-checkpoint", "--reject-foreign"].includes(
  args[0],
);
const rejectForeign = args[0] === "--reject-foreign";
const handoff = args[0] === "--handoff" || args[0] === "--handoff-checkpoint";
const resume = args[0] === "--resume" || args[0] === "--resume-checkpoint";
const marker = resume || rejectForeign ? args[1] : randomUUID();
const git = {
  repo: "https://github.com/octocat/Hello-World.git",
  branch: `verify/${marker}`,
  baseCommit: "7fd1a60b01f91b314f59955a4e4d4e80d8edf11d",
};
const actor = { tenantId: "workspace-check", ownerId: marker };
const partial = checkpoint || process.argv.includes("--checkpoint-only");
const probeGit = process.argv.includes("--probe-git");
class CheckFailure extends Error {}
function check(value: unknown, message: string): asserts value {
  if (!value) throw new CheckFailure(message);
}
// A temporary checkout isolates GitHub connectivity from persistent storage.
async function probeCheckout(guest: Guest, signal: AbortSignal) {
  const root = `/tmp/navi-git-${marker}`;
  const result = await guest.run(
    `set -eu
mkdir -m 700 '${root}'
${prepareGit(git).replaceAll("/work", root)}
${verifyGit(root, true, marker, git)}`,
    { signal, user: "user", cwd: "/", timeoutMs: 0, limit: 65536 },
  );
  console.log("临时工作树 Git 检出及修改校验退出码", result.exitCode);
  return result.exitCode === 0;
}

async function verify(
  config: E2BConfig,
  store: typeof import("../apps/control-plane/src/storage.ts"),
) {
  const { client } = await import("../apps/control-plane/src/infrastructure/postgres/database.ts");
  const binding = checkpoint ? checkpointBinding(config, marker) : undefined;
  if (rejectForeign) {
    check(binding && (await checkE2B(config)) === "ready", "无法确认第二套凭据有效");
    check(
      await isForeignCheckpoint(client, marker, binding, hostname()),
      "无法证明异凭据拒绝，请核对配置、主机与待领取记录",
    );
    console.log("同策略异凭据不能领取，未创建实例或读取工作目录");
    return;
  }
  const target = {
    model: "workspace-check",
    ref: binding
      ? binding.ref
      : handoff || resume
        ? handoffRef(config, marker, process.env.SANDBOX_STORAGE_ID)
        : fingerprint(marker),
    sandbox: true,
    cloud: {
      allowInternet: config.allowInternet,
      allowedDomains: config.allowedDomains,
      workRoot: config.agenticFS ? ("volume" as const) : undefined,
      storage: config.agenticFS ? ("agenticfs" as const) : undefined,
    },
  };
  let previous: string | undefined;

  const workspace = resume
    ? (await store.listWorkspaces(actor))[0]
    : await store.createWorkspace(actor, target, partial ? undefined : git);
  check(
    workspace && workspace.ref === target.ref && workspace.status === "active",
    "Workspace 创建或核验失败",
  );
  let sessionId = workspace.sessionId;
  if (!resume) {
    const session = await store.changeWorkspace(actor, workspace.id, "sessions");
    check(session && typeof session !== "string" && "title" in session, "Session 绑定失败");
    sessionId = session.id;
  }
  check(sessionId, "找不到已有会话");
  if (resume) {
    if (binding) {
      const saved = await store.getWorkspace(actor, sessionId);
      check(
        saved?.workspace?.id === workspace.id && !saved.running && saved.ref.workCheckpoint,
        "原检查点或空闲工作区不可用",
      );
      check(
        await checkpointMatches(sessionId, saved.ref.workCheckpoint, marker),
        "共享目录缺失或检查点内容不符，未领取",
      );
      check((await checkE2B(config)) === "ready", "无法确认原凭据有效，未领取");
      const proof = await claimCheckpoint(client, {
        marker,
        binding,
        host: hostname(),
        sessionId,
        checkpoint: saved.ref.workCheckpoint,
      });
      check(proof, "检查点不匹配、主机相同或已领取");
      previous = proof.instance;
      await proveTranscript(sessionId, marker, proof.sdk).catch(() => {
        throw new CheckFailure("已领取，SDK 原生历史恢复失败");
      });
      console.log("已核验共享检查点和 Claude SDK 原生续接请求（本机模拟上游）");
    } else previous = await claimHandoff(client, marker, target.ref, hostname(), sessionId);
    check(previous, "交接记录缺失、已领取、主机相同或存储与环境不匹配");
  }
  console.log("验收 Workspace", workspace.id);
  console.log("本次测试 Session", sessionId);
  let probeOk = false;
  let lastGuest: string | undefined;
  for (const first of resume ? [false] : handoff ? [true] : [true, false]) {
    const saved = await store.getWorkspace(actor, sessionId);
    check(
      saved?.workspace?.id === workspace.id &&
        !saved.running &&
        saved.workspace.status === "active",
      "Workspace 身份或占用状态异常",
    );
    check(
      partial ||
        (saved.workspace.git?.branch === git.branch &&
          saved.workspace.git.repo === git.repo &&
          saved.workspace.git.baseCommit === git.baseCommit),
      "Git 绑定不匹配",
    );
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
        check(guest.info && fingerprint(guest.info.id) !== previous, "拒绝使用旧实例");
        if (!first && !partial) {
          // Do not fetch or initialize a missing checkout on the recovery host.
          const probe = await guest.run(
            "test -d /work/.navi-git && test -f /work/repo/.git && test -f /work/proof.txt",
            { signal, user: "user", cwd: "/", timeoutMs: 15000, limit: 4096 },
          );
          check(probe.exitCode === 0, "未发现原工作树，禁止重新检出");
        }
        return guest;
      },
      {
        sessionId,
        workspaceGit: saved.workspace.git,
        report: () => {},
        reportEnvironment(step) {
          if (step.status !== "running")
            console.log("环境复核", step.environment?.state, step.environment?.digest.slice(0, 12));
        },
      },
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
${partial ? "" : verifyGit("/work", first, marker, git)}`;
      const result = await run(command);
      check(result.exitCode === 0, first ? "首次命令或 Git 检出失败" : "重建后文件或 Git 校验失败");
      console.log("只读 /input 原件 SHA-256 一致");
      const current = guest?.info?.id;
      check(current && fingerprint(current) !== previous, "未确认新实例身份");
      previous = fingerprint(current);
      lastGuest = current;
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
  if (handoff) {
    check(lastGuest, "缺少实例释放记录");
    if (binding) {
      const saved = await store.getWorkspace(actor, sessionId);
      check(saved?.ref.workCheckpoint, "检查点未持久化");
      const sdk = await proveTranscript(sessionId, marker);
      await publishCheckpoint(
        client,
        { marker, binding, host: hostname(), sessionId, checkpoint: saved.ref.workCheckpoint },
        lastGuest,
        sdk,
      );
      console.log("请在另一台主机执行 pnpm workspace:check --resume-checkpoint", marker);
      return;
    }
    await publishHandoff(client, marker, target.ref, hostname(), lastGuest, sessionId);
    console.log("请在另一台主机执行 pnpm workspace:check --resume", marker);
    return;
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
    (handoff && args.length === 1) ||
      ((resume || rejectForeign) &&
        args.length === 2 &&
        /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(marker)) ||
      (args.every((arg) => ["--checkpoint-only", "--probe-git"].includes(arg)) &&
        (!probeGit || partial)),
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
  const shared = process.env.NAVI_TEST_SHARED_DATA_DIR;
  if (checkpoint && !rejectForeign) {
    check(
      shared && isAbsolute(shared) && (await checkedEntry(shared)).isDirectory(),
      "请配置独立的共享测试目录 NAVI_TEST_SHARED_DATA_DIR",
    );
  }
  const dir =
    checkpoint && !rejectForeign ? shared : await mkdtemp(join(tmpdir(), "navi-workspace-live-"));
  process.env.NAVI_DATA_DIR = dir;
  try {
    const store = await import("../apps/control-plane/src/storage.ts");
    try {
      await verify({ ...config, idleSeconds: 300 }, store);
    } finally {
      await store.closeStore();
    }
  } finally {
    if (dir && (!checkpoint || rejectForeign)) await rm(dir, { recursive: true, force: true });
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
