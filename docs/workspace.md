# 云端工作区、SDK 工作目录与会话快照

[文档导航](README.md) · [多实例续接](scheduling.md) · [资源回收](idle.md) · [备份](development.md#数据与备份)

## 临时验证、工作文件和交付产物

| 目的 | 方式 | 保留范围 |
| --- | --- | --- |
| 临时验证 | Bash 在 `/tmp` 生成并验证 | 虚拟 Bash 每条命令使用独立环境。云端临时文件可能随实例复用，不进入平台检查点 |
| 跨轮开发 | Bash 写入 `/work` | 挂载卷直接保留文件。快照模式在命令成功后保存 |
| 只交付文件 | `save_file(name, content)` | 成功结束后在回复中预览或下载，无需启动云实例 |
| 保留源码并交付 | 写入并验证 `/work`，再用 `save_file(name, sourcePath)` | 发布所选版本，后续修改工作文件不影响已发布产物 |

虚拟 Bash 中，验证和保留可在同一条命令完成，例如 `echo ok > /tmp/test.txt && grep -q ok /tmp/test.txt && cp /tmp/test.txt /work/result.txt`。仅需验证时省略最后一步。`sourcePath` 只读取已保存的工作区文件，不能直接访问临时目录。

### 上传本地文件

在有 Bash 权限的空闲会话中打开「工作区 → 上传本地文件」，选择一个 TXT、CSV、TSV 或 JSON 文件，点击「上传到工作区」。选择文件不会发送内容。成功后面板打开新文件，下一轮 Bash 可以从 `/work` 读取。文件会留在工作区，工具可读取其中的数据，请勿上传凭据。

`POST /v1/sessions/:id/workspace/upload` 只接受 JSON 字段 `version`、`name` 和 `content`。使用选取文件时的目录版本。文件须为非空 UTF-8 文本，最多 128,000 字节，不含 NUL。只在根目录新建普通文件，不接收路径或隐藏文件，不解析 JSON 或表格内容。接口沿用下方导入的归属、版本、忙碌和重名检查。持久卷需要在线实例。连接中断后先刷新核对文件，系统不会自动重试。

### 按需导入

在有 Bash 权限的会话中，打开「工作区 → 从本会话导入产物」，选中轮次和文件后点击「导入工作区」。复制的是所选回复发布的那一版。不会创建云实例或改动原产物。快照模式下，下一次 Bash 使用更新后的检查点。持久卷模式要求已有运行中的沙箱，导入在独占写入期间核对目录版本并以硬链接发布，重名或不支持该操作时不会覆盖原文件。结果未知时先检查状态，禁止自动重试。工作区中的文件仍只读，后续修改通过对话完成。

`POST /v1/sessions/:id/workspace/import` 只接收 `fileId` 和当前工作区 `version`。服务端按租户、用户、会话和成功轮次读取已发布的文本产物，复用文件完整性校验和恢复检查点的版本检查。每次只导入一个普通文件，不支持点开头的隐藏文件。重名（含大小写和 Unicode NFC 等价形式）、归档、版本过期或会话忙碌时返回 409。结果未知时先刷新工作区，不自动重试。

## 云端 Workspace

已启用 Bash 的云端会话自动拥有一个工作区。在文件面板的「工作区管理」中查看容量、归档、恢复或绑定 Git。面板始终只读。管理独立工作区可直接使用 API，所有访问均按当前租户和用户隔离。

| 请求 | 行为 |
| --- | --- |
| POST /v1/workspaces | 提供已注册云端目标的 ref 和可选 git，创建 active 工作区。需有可发现的目标，不启动沙箱 |
| GET /v1/workspaces 或 GET /v1/workspaces/:id | 查询列表或元数据，计算节点和文件服务均可离线 |
| POST /v1/workspaces/:id/sessions | 提交空对象绑定会话，重复提交返回同一会话 |
| POST /v1/workspaces/:id/archive 或 /resume | 提交空对象归档或恢复，不删除数据，不自动启停沙箱 |
| POST /v1/workspaces/:id/git | 绑定下方对象，首次确认后不可更换 |
| GET /v1/sessions/:id/workspace | 按会话读取文件列表和版本，云端额外返回 workspace |

运行中、终端占用或写入结果待确认时，变更返回 409。归档后可以浏览目录，发起新 Run 返回 WORKSPACE_ARCHIVED。归档不终止已启动的后台服务。需要立即停止计算时请另行使用沙箱管理。默认空闲 30 分钟休眠，连续未使用 2 小时释放。工作区恢复不会重放命令。

### 统一工作目录

新会话只需使用 `/work`。检查 `GET /v1/sessions/:id/workspace` 的 `workspace.workRoot` 可区分存储方式。读取文件沿用 `/workspace/file?path=…&version=…`，路径相对工作区。目录更新后重新获取版本。

| 存储方式 | 写入与恢复 | 沙箱不可用时 |
| --- | --- | --- |
| 快照 | 成功的 Bash 命令生成检查点，可按轮次恢复 | 可浏览已保存的快照 |
| 持久卷（`workRoot=volume`） | 挂载到 `/work`，写入立即生效，重建后重新挂载 | 优先使用独立只读挂载，再尝试手动保存的副本。两者均不可用时显示离线状态 |

持久卷模式中，失败或取消不会撤销已写入的文件。不要自动重放命令。终端「保存离线副本」只采集普通文件，忽略 Git 元数据和依赖缓存。副本受检查点大小限制，不用于恢复挂载目录。关闭终端不会自动复制文件。需要回退项目时先检查 Git 状态和未提交修改。平台拒绝对持久卷执行整轮快照恢复。

文件面板只读，浏览不会启动或唤醒实例。`volumeState` 可为 `live`、`mounted`、`snapshot`、`offline` 或 `unavailable`。运行中的实例优先走已连接的执行节点。实例休眠或释放时，控制面只访问已配置的独立读卷服务和已有离线副本。目录版本绑定读取来源和目录元数据，切换来源时需刷新。每次读取扫描目录，跳过 Git 元数据、缓存、链接、特殊文件及超过 2 MiB 的单个文件。列表上限 100000 项。存储配额另由卷管理。

旧会话沿用原指纹和原挂载点，不迁移数据。只有旧双目录会话保留「工作文件」和「持久卷」两个入口及 `/workspace/volume` 读取路径。旧 Git worktree 继续使用 `/mnt/data/repo`，以保留绝对路径引用。

### 独立浏览 AgenticFS

[阿里云 AgenticFS 使用限制](https://help.aliyun.com/zh/nas/product-overview/limits/)说明 Linux 计算节点可通过 NFS v3 挂载 AgenticSpace 接入点。可复用能访问该接入点的 ECS。macOS 无法直接挂载。沙箱 API Key 或 Volume 名称本身不提供操作系统文件访问。

1. 在存储网络可达的 Linux 节点上，将与沙箱相同的 AgenticSpace 接入点及相同的目录前缀只读挂载到专用目录。使用存储侧只读授权，确保服务进程可读取会话目录。该目录下应直接包含去掉连字符的会话 UUID 子目录。使用 `findmnt -T /mnt/navi-reader` 核对实际来源及 ro 标志。不要将其他租户的任意目录绑定为会话根。
2. 运行项目现有 Workspace 服务，需要 Node、项目依赖和 `/usr/bin/python3`。在服务环境配置以下变量。独立读卷时不设 `NAVI_DATA_DIR`。使用内部端口，不公开给浏览器。

```dotenv
NAVI_AGENTICFS_ROOT=/mnt/navi-reader
NAVI_AGENTICFS_SCOPE=<受信任执行节点的 storageScope>
NAVI_AGENTICFS_TARGETS=<指向此卷的目标 ref，多个用逗号分隔>
NAVI_WORKSPACE_TOKEN=<独立随机服务凭证，至少 24 个字符>
HOST=127.0.0.1
NAVI_WORKSPACE_PORT=4316
```

3. 从受保护的 Agent Server `/capabilities` 获取 storageScope（[密钥轮换与旧工作区](scheduling.md#持久卷存储归属)），核对会话目标 ref 与该节点的卷配置。作用域或目标不符时服务拒绝读取。启动 `node --import tsx apps/agent-server/src/workspace/main.ts`。上例绑定回环地址，适合同机控制面或受保护的转发。跨主机部署请通过私网和受保护的 HTTPS 反向代理访问。
4. 在控制面设置 `NAVI_VOLUME_URL` 为上述服务的根地址，并设置相同的 `NAVI_WORKSPACE_TOKEN`。保留检查点服务原有的 `NAVI_WORKSPACE_URL`。重启配置变更的服务。节点不需要沙箱或模型密钥。
5. 验收时选择已休眠或已释放的会话。检查工作区响应为 `volumeState=mounted`，核对目录及沙箱状态。服务拒绝可写挂载，浏览时不会发起实例创建或唤醒请求。无法读取时显示离线或连接提示。

### 云端 Git

仅对配置 AgenticFS 且允许访问 github.com 的云端 Bash 目标开放。模板需要 Git、/bin/sh 和 mktemp。绑定时填写公开 GitHub 仓库的 HTTPS 地址、新建的本地分支名和真实的 40 位小写提交 SHA。示例中的 SHA 仅用于说明格式。

```json
{
  "repo": "https://github.com/example/project",
  "branch": "feature/review",
  "baseCommit": "0123456789abcdef0123456789abcdef01234567"
}
```

绑定只记录配置。下次云端 Bash 首次连接时按固定提交浅取，在 /work/.navi-git 保存元数据，创建 /work/repo 工作树。每次仓库命令需切换到该目录。重新连接时校验仓库、分支和基线，保留后续提交与未提交修改。现有目录不匹配或部分初始化时会阻止命令，请先检查挂载和目录，避免删除未保存内容。私有凭据、自动推送和自动构建不在此流程内。

文件面板隐藏 Git 元数据。离线副本也不包含 Git 历史。请单独备份仓库，工作区归档只改变状态。

### 同基线并行任务

在已绑定 Git 的工作区打开「工作区管理 → 并行任务与结果对比」。核对仓库和基准提交，分别填写 A、B 两条指令，再点「提交两个任务」。例如让 A 从给定版本审查兼容性，B 审查错误处理。两项各自使用模型和工具，可能分别产生费用。只有一个可用执行槽时，任务会排队。

每项都创建独立的 Session、工作区和本地分支，沿用源工作区绑定的目标、仓库和固定提交。首次云端 Bash 按上节规则初始化工作树。当前工作目录、未提交修改、额外本地提交、附件、会话历史和沙箱都不会复制。两个任务仍可能访问相同外部服务，文件隔离无法撤销外部操作。

对比面板展示最近 20 组任务的首轮指令、状态、分支和输出摘要，长回复仅展示前 4,000 个字符。点「打开会话」查看完整记录、处理审批或继续对话。取消只作用于对应的首轮 Run。重新打开源面板可核对结果。连接中断时先刷新，同一标签页刷新后会用暂存的请求编号查询原组，超出最近 20 组时也能核对。没有回执时可重新输入原指令并点击「确认原请求」。浏览器只暂存编号，关闭标签页或清除会话存储后请先核对任务列表，避免创建重复任务。

- `POST /v1/workspaces/:id/parallel` 使用 UUID 格式的 `Idempotency-Key` 请求头，JSON 只包含 `a` 和 `b` 两个非空字符串，每项最多 1,000 字符。源工作区必须归当前用户所有、未归档且支持 Git。数据库迁移 [009](../apps/control-plane/src/infrastructure/postgres/migrations/009.sql) 记录两条首轮 Run。任务在同一事务入队，后续独立执行。同工作区、同编号、同指令返回原组，改动指令返回 409。
- `GET /v1/workspaces/:id/parallel` 只返回当前用户有权查看的分组。携带 UUID 格式的 `Idempotency-Key` 时只查询指定组。取消沿用 `POST /v1/runs/:id/cancel`。不会自动合并、推送或创建 PR。

### 跨实例验收

2026-12-28 阿里云杭州实测通过。使用独立 PostgreSQL、命名卷和固定提交的 octocat/Hello-World 仓库。首次检出后修改 README、新建未跟踪文件，写入 /work 验证标记。确认旧实例释放后创建不同实例，复核原分支、HEAD、远端、工作树状态、文件内容及 /work 标记。另以禁止公网访问的卷测试校验 SHA-256。已确认测试实例释放。完整模式的独立验证目录保留在测试卷中。单次验收未覆盖多租户隔离或云端满容量压力。

在专用空测试库上设置 NAVI_TEST_DATABASE_URL，将完整沙箱配置放入当前进程环境。使用本机配置文件时可运行以下命令。脚本直接使用控制面存储与执行适配器，不调用模型。每次验收最多创建两个计费实例，仅销毁本次创建且归属匹配的沙箱。未确认原实例释放时停止。测试库会保留测试记录，本地临时工作卷会清理，完整模式的远端测试目录保留在输出的 Session UUID 所对应的子目录中。

```sh
node --env-file=.local/cloud.env --env-file=.local/packages.env --import tsx scripts/workspace-live.ts
```

- 默认完整模式需要 [AgenticFS 配置](sandbox.md#agenticfs-持久目录)和可达的 github.com。固定检出 octocat/Hello-World，修改 README、写入未跟踪文件，确认没有生成自动检查点。确认新旧实例 ID 不同后核对原分支、提交、远端、Git 状态及文件内容。重新克隆无法通过随机标记校验。
- 无挂载时可追加 `--checkpoint-only` 单独验证 /work。再追加 `--probe-git` 可在首个实例的临时目录测试 GitHub 检出与修改。探测失败会返回非零退出码。两个选项均不验证 Git 跨实例持久化。
- 已设置全部环境变量时也可用 `pnpm workspace:check`。完整模式缺少挂载配置时直接退出，不自动降级。

### 双主机交接验收

仅在获准的测试资源上执行。两台主机需分别具备项目依赖、不同主机名、同一个独立测试库 NAVI_TEST_DATABASE_URL 和相同的 AgenticFS 卷、模板、网络策略及[环境定义](environment.md)。如需测试密钥轮换，先按[存储归属](scheduling.md#持久卷存储归属)确认两套凭据对应同一物理存储。不得通过伪造相同的 SANDBOX_STORAGE_ID 绕过账户隔离。

1. 在主机 A 执行 `pnpm workspace:check --handoff`。它创建独立工作区，写入 Git 改动、未跟踪文件和标记。只有验证内容并确认实例释放后才会生成交接记录。
2. 在主机 B 使用上一步输出的 `pnpm workspace:check --resume <交接 UUID>`。先校验工作区、会话、存储归属、主机名与配置指纹，再一次性领取交接记录。新实例必须与原实例不同，缺少原工作树时中止。检查 Git 分支、提交、远端、已跟踪与未跟踪文件的字节、输入及工作文件，成功后释放并归档。
3. 两端都需保存脱敏输出并确认退出码为零。主机名只能排除同名执行，真实物理主机独立性需结合部署记录核实。两步合计创建两个计费沙箱，均不调用模型。验收使用独立测试库中的 navi_test_handoffs 表，保留验收记录和远端目录。领取后失败时先核对云端实例和存储，禁止重复领取或自动重放。排查后从新的验收工作区重新开始。

### 双主机检查点、SDK 历史与异凭据拒绝

本项与上面的 AgenticFS Git 工作树验收分开执行。两台授权测试主机使用同一专用 PostgreSQL 测试库、相同版本的 SDK、相同的云端 API 地址、模板、网络策略和环境定义。使用独立进程环境，不配置 AgenticFS，可保持禁止公网。两端为原凭据配置相同绝对路径的 `NAVI_TEST_SHARED_DATA_DIR`，预先创建独立的共享测试目录，确保属主 UID 一致、权限 0700。不要使用生产会话目录或把 SDK 历史挂入来宾。

1. 主机 A 执行 `pnpm workspace:check --handoff-checkpoint`。验收原件和 /work 标记，发布检查点并确认沙箱释放。在共享目录中通过已安装的 Claude Agent SDK 创建独立的测试历史。保存交接 UUID。
2. 主机 B 的独立进程使用第二套已授权的测试凭据，执行 `pnpm workspace:check --reject-foreign <交接 UUID>`。这个进程无需共享目录权限。脚本通过云端只读列表验证凭据有效，要求相同策略、不同凭据和未领取的记录。它用生产环境的归属检查逐项验证查询、休眠、唤醒和销毁均被拒绝，并实际尝试领取，意外成功则回滚。不会创建沙箱或读取原文件。错误配置、无效密钥、相同凭据、已领取和相同主机名均不计作通过。
3. 主机 B 使用原凭据执行 `pnpm workspace:check --resume-checkpoint <交接 UUID>`。先核对原会话共享检查点内容，缺失时不领取。一次性领取后检查 SDK 原生续接和本机 Messages 测试服务实际收到的首轮随机标记、首次答复与新问题。随后在新沙箱验证恢复的文件和输入字节，确认实例释放并归档。SDK 与业务文件分别验证，过程中不调用付费模型。

两次创建实例会计费。保存三次命令的脱敏输出、退出码和部署证明。凭据不同可能只是同一账号换密钥，需要独立核对云账号归属和物理主机。负向探测验证平台对凭据的约束，未尝试在云厂商侧访问他人资源。领取后失败应先人工核对资源，禁止自动重试。验收表 `navi_test_checkpoint_handoffs` 记录领取状态、版本和内部归属摘要，不保留明文凭据。测试库和共享目录中的测试历史均保留，验收后按本地测试数据策略清理。

### 独立文件服务

默认通过可用 Agent Server 访问共享卷。需要计算节点下线后仍能浏览文件时，设置至少 24 个字符的独立随机密钥 NAVI_WORKSPACE_TOKEN，在同一 Compose 项目中运行以下命令。

```sh
docker compose -f compose.yaml -f compose.workspace.yaml up -d --build
```

该服务仅在内部网络开放，使用与 Agent Server 相同的文件所有者和 sdkdata 卷。自行部署时使用 node --import tsx apps/agent-server/src/workspace/main.ts，指定 NAVI_DATA_DIR 为实际共享的 sessions 目录，默认端口 4316。在控制面设置 NAVI_WORKSPACE_URL 指向服务根地址，双方配置相同的 NAVI_WORKSPACE_TOKEN。服务故障时文件请求返回 503，不回退到其他节点。升级时先排空旧进程并备份数据库与卷，再同步升级控制面、执行节点和 Web。迁移 007 保留现有目录。旧执行协议无法读取扩容后的检查点。

## 会话工作区

在已启用 Bash 的会话顶部打开「工作区」。持久卷显示实时文件或标明的离线副本。快照模式展示本会话 `/work` 已保存的检查点。运行期间只读，Bash 步骤结束、任务状态变化和窗口重新获得焦点时刷新。手动刷新可以查看其他窗口提交的版本。快照模式只显示已经提交的写入。

- 工作区按目录层级列出文件和文件夹。点击文件夹展开或收起，浏览列表不会请求文件正文。已发布的交付物可在对话中预览或下载。
- 要修改文件，在对话中说明路径和修改要求。云沙箱也可打开[终端](sandbox.md#直接查看云端文件)执行命令并保存 /work。
- 云端目录和文件合计最多 100000 项、总量 500 MiB。本地虚拟 Bash 维持 2048 项、总量 16 MiB。两者单文件上限均为 2 MiB。超过 2048 项时按完整路径搜索，每页 100 项。工作区不展示 SDK 主目录、凭据、执行记录或宿主机目录。

### 大容量检查点

500 MiB 按原始文件字节计，文件和目录共享条目上限。存储配额、保留策略及 Git 工作树独立管理。单个满容量检查点经 Base64 编码约为 667 MiB，另需路径和元数据空间。云端采集需在 /tmp 暂存编码后的快照，持久卷需为多个历史版本留足空间。Agent 仍在内存中校验完整文件集合，并发运行前请根据实际内存和磁盘余量验证容量。

旧的小型 JSON 检查点可直接读取。大检查点按记录编码，读取时校验结束标记、条目和字节总数。云端上传及采集使用文件流，部署时同步更新控制面、Agent Server 和独立文件服务。旧节点不支持新格式。可用以下命令在本机串行执行满容量测试，建议至少预留 4 GiB 临时磁盘。

```sh
NAVI_LARGE_WORKSPACE_TEST=1 pnpm exec vitest run --no-file-parallelism tests/unit/{workspace-io,sandbox-transfer}.test.ts
```

### 接口与版本

| 请求 | 用途 |
| --- | --- |
| `GET /v1/sessions/:id/workspace` | 返回版本、运行状态和目录项，不包含文件内容 |
| `GET /v1/sessions/:id/workspace/file?path=…&version=…` | 按相对路径读取指定版本，响应为禁止缓存的附件 |
| `PUT /v1/sessions/:id/workspace/file` | 人工写入已禁用，返回 `403 READ_ONLY` |

快照模式下，控制面先验证身份和会话工具权限，优先读取已确认的工作检查点，否则读取 SDK 快照中的虚拟文件系统。读取版本已过期时返回 409。Agent Server 也拒绝通过工作区接口提交 edit 请求。

### 按轮查看和恢复

仅快照模式提供按轮次比较和恢复。新任务结束后，在答复下方点击「工作区变更」查看本轮净变化。可选择具体路径，在统一或并排视图查看前后两版。浏览器只读。要调整单个文件，在对话里指定路径和要求。失败、中断或取消的轮次只显示此前已经提交的检查点。没有可比记录的历史轮次不会补推变更。

确认「恢复到本轮修改前」或「恢复到本轮修改后」会替换当前整个 `/work` 快照，包含后续轮次和终端保存的内容。恢复会生成新检查点，不执行历史命令。对话、已发布产物、进程、外部操作和 AgenticFS 均保持原状。云端实例在下次 Agent 执行 Bash 时同步文件。终端会检查已保存的内容，遇到冲突会拒绝连接。已打开的实时预览可能暂时仍显示原服务内容。

| 请求 | 用途 |
| --- | --- |
| `GET /v1/sessions/:id/workspace/changes/:runId` | 返回变更列表、当前工作区版本和占用状态 |
| 同一地址带 `?path=src/main.ts` | 仅读取该轮发生变化的文本路径，返回 before 与 after |
| `POST /v1/sessions/:id/workspace/changes/:runId/restore` | 提交当前 version 和 point（before 或 after），只允许恢复服务端已记录的快照 |

控制面在成功提交本轮首个 Bash 检查点的事务中记录原始版本，之后每次只推进终点。恢复请求先校验归属、会话状态和版本，复制目标后再锁定会话并复核。任务运行、终端占用或版本冲突返回 409。缺失历史快照返回 410。历史对比遵循下方工作区清理策略，清理旧版本会影响相应轮次的查看和恢复。升级时需同时更新控制面和 Agent Server。

### 组件选型

变更对比沿用 [CodeMirror Merge](https://github.com/codemirror/merge) 与 [jsdiff](https://github.com/kpdecker/jsdiff)，复用现有只读限制和语言加载，按需加载并排组件。公共协议只传路径、类型、行数和按需读取的原文。二进制、目录和前后合计超过 256 KiB 的文件只展示状态。行数统计受计算预算约束，未完成的项不计入汇总。

目录使用 [Headless Tree](https://github.com/lukasbach/headless-tree)。文本查看器通过 CodeMirror 同时禁用编辑和 DOM 输入，保留选择、复制、行号及[语法高亮](artifacts.md#只读源码高亮)。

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
└── work-checkpoints/             已确认的 Bash 工作文件
```

1. 新会话从空目录开始。续聊只加载带有空文件 `.navi-v1` 完成标记的指定快照。控制面从 PostgreSQL 读取工作区指针 `sessions.workspace_version` 和可空的 `sessions.harness_state`。Agent Server [创建本轮目录](../apps/agent-server/src/workspace/workspace.ts)，复制该版本的工作文件和指定的 SDK 会话记录。每轮使用新的绝对路径，工作文件应使用相对路径寻址。
2. SDK 通过 `resume` 和 `forkSession` 续接。成功后，Agent Server 在独占创建的候选版本目录里再次复制工作文件和新会话记录，完成后才发出 `done`。工作文件优先采用文件系统写时复制，不支持时使用普通复制。禁止硬链接，旧进程持有的文件描述符仍指向其原始文件。
3. 控制面在[成功事务](../apps/control-plane/src/infrastructure/postgres/completion.ts)中检查 Run 状态、执行代次与数据库租约，同步提交产物、平台工作区版本和 Harness 恢复引用。只有数据库指定的版本可用于续接。迟到结果即使生成了候选目录，也不能替换已提交版本。恢复不按目录时间或名称排序选择版本。

工作区模块只使用平台分配的 UUID 选择快照。内部执行协议的 `harnessState` 可以为空，也可以携带格式标识和不透明引用。无原生历史的实现仍可保存工作文件。[Claude 适配器](../apps/agent-server/src/harness/claude/workspace.ts) 只接受 `claude-v1` 并校验原生 UUID，其他格式不交给 SDK。恢复引用不写入公开事件或追踪元数据。

## Bash 工作草稿

Agent Server 在报告成功的 Bash 步骤时，将虚拟 `/work` 状态独立保存到会话的 `work-checkpoints` 目录。控制面在同一事务内先锁定会话，再校验租约、提交步骤和更新 `sessions.work_checkpoint`。未确认的命令、清理期间的在途写入和外部副作用不保证恢复。工作卷须与数据库配套备份，维护命令按下文保留策略检查并清理旧草稿。

快照模式下，下一轮先加载原有 SDK 快照，再覆盖已确认的虚拟文件状态。缺少指定草稿时终止加载，禁止回退到空目录。成功提交新 SDK 快照后清空草稿指针。取消、失败或中断均不发布半成品，不自动重跑命令。旧版本已清理的文件无法由新机制还原。

## 升级与恢复

已经使用工作区 v1、仅需迁出数据库内联附件时，请按[文件转换指南](development.md#数据与备份)操作。以下说明适用于更早的会话结构。

本次为[破坏性变更](../loop/ADR.md#adr-005)。旧库无法直接启动，新环境不会导入旧会话或快照。先排空任务，停止旧服务和维护脚本，配套备份数据库、工作卷及配置。保留旧环境，勿清空原目录或删除卷。

**源码部署**　以本地开发脚本的 PostgreSQL 为例，选择未使用过的库名和目录。在同一终端执行以下命令。任一步失败时停止，核对名称和端口。

```sh
createdb -h 127.0.0.1 -p 55437 -U navi navi_workspace_v1 &&
mkdir "$PWD/.local/sessions-v1" &&
DATABASE_URL=postgres://navi@127.0.0.1:55437/navi_workspace_v1 NAVI_DATA_DIR="$PWD/.local/sessions-v1" pnpm dev:pool
```

后续启动沿用相同的两个环境变量，只运行最后一行。控制面启动时按[迁移版本](development.md#数据库迁移版本)初始化或升级数据库。所有 Agent Server 和维护命令必须使用同一个绝对路径。不要混用新旧服务。

**Compose 部署**　先停止旧项目以释放端口。选择未使用过的项目名，例如运行 `docker compose -p navi-workspace-v1 up --build -d`，让 Compose 创建独立的数据库卷和工作卷。后续命令沿用该项目名。

**回滚**　停止新服务，保留新库和工作卷，再用旧程序与原配置启动原来的数据库和配套工作卷。两套环境的数据彼此独立，回滚不会带回新环境中的操作。切换后刷新页面，从会话列表重新选择会话。

如果已提交快照或其中的工作目录丢失，本轮会失败。请核对挂载和权限，从匹配的备份恢复数据库及工作卷。仅原生会话记录缺失时，仍可使用现有工作文件，并按[数据库上下文恢复逻辑](../apps/agent-server/src/harness/claude/context.ts)补充有限的对话历史。

## 隔离与容量边界

- 访问路径前校验 UUID。逐级检查来源目录和待复制条目，拒绝符号链接、多重硬链接、特殊工作文件、跨设备子目录、属主错误以及允许组或其他用户写入的条目。只复制指定的原生 JSONL 历史，不导入旧配置、插件和凭据。
- 运行结束时清理本次临时目录。强杀可能遗留临时目录，旧快照和未提交的候选版本也会占用空间。按需运行下方的维护命令。监测磁盘容量，备份时保留数据库及匹配的工作卷，避免在运行中手工删除目录。每轮复制成本取决于工作文件和历史大小。
- 宿主机、挂载、父目录及服务用户须可信。此机制隔离正常 SDK 操作与失效进程对自己目录的迟到写入。无法防御同一系统用户恶意访问其他目录、校验后替换路径或同设备绑定挂载，无法撤销外部工具副作用。模型仅获授权使用制品工具。

## 检查用量与清理旧版本

如需同时核对 Run 与 Task 事件、交付文件、SDK 记录和沙箱状态，参见[存储用量与清理预演](storage-report.md)。

使用与 Agent Server 相同的系统用户，在仓库根目录显式设置 `DATABASE_URL` 和绝对路径 `NAVI_DATA_DIR`，确保数据库与挂载卷来自同一个环境。命令不读取 `.env`，不执行迁移，不调用模型。运行 `pnpm workspace:maintain` 默认只读，输出 JSON 清单。

- `volumeBytes`、`availableBytes` 表示扫描开始时整个文件系统的容量和可用空间。`snapshotBytes`、`checkpointBytes`、`attemptBytes`、`eligibleBytes` 和 `deletedBytes` 按可验证目录内的文件长度统计，单位为字节。`sdkBytes` 单列 Claude 原生会话记录的大小，已包含在 `snapshotBytes` 中。共享数据块、稀疏文件和元数据会影响实际释放空间。统计不含旧布局、未知目录或检查失败的会话。
- SDK 快照和 Bash 草稿分别计算保留范围。清单中草稿以 `work-checkpoints/` 开头。默认保留当前数据库指针、其余版本中最近的两个，以及最近 30 天内修改过的所有快照。历史 Run 引用的基线、起始和结束检查点也始终保留，以便查看每轮文件差异。版本时间取目录树的最新修改时间，保留期按数据库时钟计算。可用 `pnpm workspace:maintain --days 60` 指定 1 到 36500 的整数天数。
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
