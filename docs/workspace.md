# SDK 工作目录与会话快照

[文档导航](README.md) · [多实例续接](scheduling.md) · [资源回收](idle.md) · [备份](development.md#数据与备份)

## 每轮使用独立目录

所有 Agent Server 使用同一服务用户和相同绝对路径下的共享存储。源码默认根目录为 `apps/agent-server/.local/sessions`，管理员可通过 `NAVI_DATA_DIR` 指定专用目录。Compose 使用 `sdkdata` 卷。

```text
<根目录>/<平台 Session UUID>/
├── attempts/run-<随机后缀>/       本次 SDK 进程的 HOME
│   ├── workspace/                当前工作目录（cwd）
│   └── .claude/                  当前配置目录（CLAUDE_CONFIG_DIR）
├── snapshots/<平台版本 UUID>/    一次执行生成的候选版本
│   ├── .navi-v1                  新格式完成标记
│   ├── workspace/                独立的工作文件
│   └── .claude/projects/         该次原生会话记录
├── workspace/                    升级前的工作文件
└── .claude/                      升级前的 SDK 历史
```

1. 控制面从 PostgreSQL 读取工作区指针 `sessions.workspace_version` 和可空的 `sessions.harness_state`。Agent Server [创建本轮目录](../apps/agent-server/src/workspace/workspace.ts)，复制该版本的工作文件和指定的 SDK 会话记录。每轮使用新的绝对路径，工作文件应使用相对路径寻址。
2. SDK 通过 `resume` 和 `forkSession` 续接。成功后，Agent Server 在独占创建的候选版本目录里再次复制工作文件和新会话记录，完成后才发出 `done`。工作文件优先采用文件系统写时复制，不支持时使用普通复制。禁止硬链接，旧进程持有的文件描述符仍指向其原始文件。
3. 控制面在[成功事务](../apps/control-plane/src/infrastructure/postgres/store.ts)中检查 Run 状态、执行代次与数据库租约，同步提交产物、平台工作区版本和 Harness 恢复引用。只有数据库指定的版本可用于续接。迟到结果即使生成了候选目录，也不能替换已提交版本。恢复不按目录时间或名称排序选择版本。

工作区模块只使用平台分配的 UUID 选择快照。内部执行协议的 `harnessState` 可以为空，也可以携带格式标识和不透明引用。无原生历史的实现仍可保存工作文件。[Claude 适配器](../apps/agent-server/src/harness/claude/workspace.ts) 只接受 `claude-v1` 并校验原生 UUID，其他格式不交给 SDK。恢复引用不写入公开事件或追踪元数据。

## Bash 工作草稿

Agent Server 在报告成功的 Bash 步骤时，将虚拟 `/work` 状态独立保存到会话的 `work-checkpoints` 目录。控制面以同一条 SQL 校验租约、提交步骤和更新 `sessions.work_checkpoint`。未确认的命令、清理期间的在途写入和外部副作用不保证恢复。工作卷须与数据库配套备份，维护命令按下文保留策略检查并清理旧草稿。

下一轮先加载原有 SDK 快照，再覆盖已确认的虚拟文件状态。缺少指定草稿时终止加载，禁止回退到空目录。成功提交新 SDK 快照后清空草稿指针。取消、失败或中断均不发布半成品，不自动重跑命令。旧版本已清理的文件无法由新机制还原。

## 升级与恢复

1. 排空并停止全部旧实例和维护任务，配套备份数据库与工作卷。控制面、Agent Server 和维护脚本一起升级。内部执行协议已变更，禁止混跑。
2. 控制面启动时执行 [020.sql](../apps/control-plane/src/infrastructure/postgres/migrations/020.sql)，只增加两列。首次读取旧记录时，若 `versioned_workspace=true`，原 `sdk_id` 同时定位旧快照和原生历史。更早的未分版会话从会话根目录恢复。无需批量改名或重写历史。
3. 下一次成功发布时写入新指针并清空旧 `sdk_id`。中断、取消或过期执行者不会推进版本。维护程序用新指针核对完成标记和对应的原生记录，旧格式仍按旧规则检查。无法确认当前版本时跳过清理。
4. 如需回滚到旧程序，先停止服务，单独保存升级后的数据，再配套恢复升级前的数据库和工作卷。旧版本无法读取新快照。恢复备份不会包含备份后的操作，请人工核对，禁止自动补发。

如果已提交快照或其中的工作目录丢失，本轮会失败。请核对挂载和权限，从匹配的备份恢复数据库及工作卷。仅原生会话记录缺失时，仍可使用现有工作文件，并按[数据库上下文恢复逻辑](../apps/agent-server/src/harness/claude/context.ts)补充有限的对话历史。

## 隔离与容量边界

- 访问路径前校验 UUID。逐级检查来源目录和待复制条目，拒绝符号链接、多重硬链接、特殊工作文件、跨设备子目录、属主错误以及允许组或其他用户写入的条目。只复制指定的原生 JSONL 历史，不导入旧配置、插件和凭据。
- 运行结束时清理本次临时目录。强杀可能遗留临时目录，旧快照和未提交的候选版本也会占用空间。按需运行下方的维护命令。监测磁盘容量，备份时保留数据库及匹配的工作卷，避免在运行中手工删除目录。每轮复制成本取决于工作文件和历史大小。
- 宿主机、挂载、父目录及服务用户须可信。此机制隔离正常 SDK 操作与失效进程对自己目录的迟到写入。无法防御同一系统用户恶意访问其他目录、校验后替换路径或同设备绑定挂载，无法撤销外部工具副作用。模型仅获授权使用制品工具。

## 检查用量与清理旧版本

使用与 Agent Server 相同的系统用户，在仓库根目录显式设置 `DATABASE_URL` 和绝对路径 `NAVI_DATA_DIR`，确保数据库与挂载卷来自同一个环境。命令不读取 `.env`，不执行迁移，不调用模型。运行 `pnpm workspace:maintain` 默认只读，输出 JSON 清单。

- `volumeBytes`、`availableBytes` 表示扫描开始时整个文件系统的容量和可用空间。`snapshotBytes`、`checkpointBytes`、`attemptBytes`、`eligibleBytes` 和 `deletedBytes` 按可验证目录内的文件长度统计，单位为字节。共享数据块、稀疏文件和元数据会影响实际释放空间。统计不含旧布局、未知目录或检查失败的会话。
- SDK 快照和 Bash 草稿分别计算保留范围。清单中草稿以 `work-checkpoints/` 开头。默认保留当前数据库指针、其余版本中最近的两个，以及最近 30 天内修改过的所有快照。版本时间取目录树的最新修改时间，保留期按数据库时钟计算。可用 `pnpm workspace:maintain --days 60` 指定 1 到 36500 的整数天数。
- `busy` 表示存在排队中或执行中的 Run、尚未过期的租约或非空的执行目录。`unverified` 表示无法取得会话锁或核实当前指针。`unsafe-or-incomplete` 表示目录不完整、不可读或有不安全条目。`changed` 表示扫描后目录发生变化。这些会话均跳过，命令不会删除执行目录、旧布局或数据库数据。

确认备份完整并核对候选版本后，管理员可以执行 `pnpm workspace:maintain --days 60 --apply`。命令重新扫描，用 `FOR UPDATE SKIP LOCKED` 锁定会话行，重新核对指针与活动状态，再将可清理版本在同一目录内重命名到独立的 `.prune-*` 路径。释放锁后重新核对目录与文件元数据，最后永久删除。命令不自动调度。

文件系统改名不随数据库事务回滚。若维护异常退出，已完成的清理仍生效，残留隔离目录会阻止该会话继续清理。应停止相关写入、比对数据库和备份，确认来源后再人工处理。此流程依赖上文的可信宿主机和挂载假设，维护期间不要手工修改目录或恢复数据库。

## 回归验证

运行 `pnpm test` 检查路径、旧目录迁移、快照独占创建和副本独立性。配置专用 PostgreSQL 测试库后运行 [pnpm test:pool](development.md#运行数据库集成测试)。测试使用已安装的 Claude Agent SDK 和本地 Messages 模拟服务。工作文件由测试程序写入。

- [维护命令](../tests/integration/maintenance.test.ts) 在独立测试库与临时目录验证默认只读、保留期、并发锁、租约保护、链接拒绝和重复执行。
- [T03、T06](../tests/integration/pool.test.ts) 在同机共享目录上让两个 Runtime 并发执行。两个 SDK 调用进行中，测试程序分别在工作目录写入同名、内容不同的文件。强杀首个实例后，另一实例在新目录原生续接，检查模型请求和两个会话的文件内容。
- [T08](../tests/integration/fencing.test.ts) 在租约到期前启动独立进程并保持可写文件描述符。PostgreSQL 判定旧 Run 中断且新一轮成功后，旧进程写入旧文件并返回迟到的 SDK 结果。验证旧文件确实被改写，数据库拒绝过期结果，下一轮仍读取最新成功的文件和历史。
- [中断续聊](../tests/integration/context.test.ts) 验证中断历史补充、原生续接和仅删除快照历史后的降级恢复。[T11](../tests/integration/idle.test.ts) 检查直接子进程退出与断流清理。

上述验证基于本机共享目录。升级 SDK 时需复核原生记录路径、跨工作目录续接及快照内容。
