# NaviPlane 里程碑进度

[文档导航](README.md)

本文保留截至 2026-12-29 的阶段记录。当前优先级见[路线图](../loop/ROADMAP.md)，后续实测见[架构评审](../loop/ARCHITECTURE.md)。按[需求与验收标准](../enterprise-agent-infra-requirements.md)和[逐项验收记录](m3-acceptance.md)跟踪。

| 阶段 | 已验证 | 仍需验证或实现 |
| --- | --- | --- |
| M1–M2 | 本地 Web、双服务、真实 Claude Agent SDK 配合本地 Messages 服务续接会话 | 容器部署回归 |
| M3 | PostgreSQL 队列、租约、幂等、SSE 恢复、强杀与排空 | 跨主机部署验证 |
| M4 | [本地多用户授权](identity.md)、SDK 目录检查、跨实例文件恢复、进程回收、Office 限额、结构化日志、追踪跳转和[旧实例写入隔离](workspace.md) | 跨主机快照清理验证 |
| M5 | [Agent 注册](agents.md)、[交互式 HTML、版本管理与多文件项目预览](artifacts.md) | 真实场景 PoC 与部署验收 |
| M08 | [技能包、MCP 服务发现和逐次授权发布验收](m08-acceptance.md) | 跨主机回归及企业凭据接入 |
| M09 | [真实模型直连、agentgateway v1.8.1 透传与 detect 验证](model-gateway.md) | 取消、故障与预算隔离实测 |

## 任务交付

- [Task V2](tasks.md)已支持独立创建、智能体指派与改派、父子任务拆分、显式关联执行、退回修改、阶段验收、一次性定时启动、跨任务依赖、执行次数预算、轮间 Token 与费用检查、分阶段文件摘要自动验收及显式中断恢复。浏览器连接本地控制面、PostgreSQL 和 Fake Harness 跑通退回重做、分阶段交付和控制面重启后的到期派发，真实业务验收待完成。普通聊天只进入执行记录。通过 Claude Agent SDK 与本地模拟 Messages 服务验证独立规划、编辑采用、默认元数据评审和用户选定的产物正文评审。真实模型规划质量待验证。
- [验证报告](verification.md)基于已记录的 Bash 命令、退出码和产物元数据。独立的本地脚本对可信 pnpm 工作树执行测试与构建，输出提交号和检查结果。命令通过仍需业务验收。
- [Git 交付](git-delivery.md)提供可信工作树的差异审阅、提交、非强制推送与草稿 PR。已在离线 Git 仓库与模拟 GitHub API 验证。真实仓库发布仍待专项验收。

## 云端能力核对

按 `55732b4` 核对，后续增量见[基座 P0 实施复核](../loop/ARCHITECTURE.md#arch-016)。实现列指可用入口，测试列指回归覆盖，实测列仅列有记录的结果。新增实测时记录版本、环境、通过范围和剩余限制，并同步[路线图](../loop/ROADMAP.md)与[问题清单](../loop/ISSUES.md)。

| 已实现 | 测试或检查 | 已有实测 | 待验收 |
| --- | --- | --- | --- |
| [Compose 双 Agent 与持久卷](../compose.yaml) | `docker compose config --quiet` 通过 | [本机停写、异库恢复和续聊](#2026-12-28-m5-本机恢复演练) | 空卷启动、升级、从备份还原卷、节点退出 |
| [Claude 与 Codex 路由](../apps/agent-server/src/harness/registry.ts) | [真实模型入口](../tests/provider/live.test.ts)、[Codex 适配器](../tests/unit/codex.test.ts) | [Claude SDK 直连 DeepSeek](model-gateway.md)通过流式、续接和写文件，[Codex 经 LiteLLM](codex.md)有单次真实调用 | 同一任务比较取消、恢复和工具权限，真实模型故障切换 |
| [节点级环境定义](environment.md)与沙箱归属校验 | [环境单测](../tests/unit/environment.test.ts)、[刷新回归](../tests/e2e/environment.spec.ts)、[双节点归属](../loop/ISSUES.md#lp-022) | 归属已做本地双节点回归。6b7e06c 禁公网实测两台先后创建的云实例均通过临时标记准备和复核，确认释放 | 真实双账号拒绝接管、原账号恢复，跨节点环境版本一致 |
| [同基线并行任务](workspace.md#同基线并行任务) | [并发提交与取消](../tests/integration/workspace-catalog.test.ts)、[Git 隔离](../tests/unit/cloud-git.test.ts)、[丢失回执](../tests/e2e/workspace.spec.ts) | PostgreSQL 验证重复提交只入队一组、取消 A 后 B 成功。独立本地 Git 工作树验证同名文件互不覆盖。浏览器用模拟接口对比结果 | 真实双沙箱同时执行、费用与释放核对 |
| [工作区文本上传](workspace.md#上传本地文件) | [浏览器交互](../tests/e2e/workspace.spec.ts)、[写入与隔离](../tests/integration/work-changes.test.ts) | 本机 PostgreSQL 与 Agent Server 验证快照写入和下一轮 Bash 读取。浏览器使用模拟接口 | 云端持久卷上传与断线核对 |
| [工作区持久化与 Git](workspace.md#跨实例验收) | [挂载校验](../tests/unit/mounted-workspace.test.ts)、[交接测试](../tests/integration/workspace-handoff.test.ts) | 阿里云杭州释放重建后，命名卷上的分支、提交、未提交修改及未跟踪文件匹配 | [两台独立主机交接](workspace.md#双主机交接验收)，保留两端脱敏记录和释放证据 |

当前问题状态按 [Issues](../loop/ISSUES.md) 各条目统计。此次核对共 24 项，全部标记 FIXED。LP-015 的直连证据见 [M09](model-gateway.md)。历史评审中的 OPEN 数量仅适用于当时版本，部署和业务验收仍按上表跟踪。

## 2026-12-28 M5 本机恢复演练

基线 `679ea89`，对应 [ADR-019](../loop/ADR.md#adr-019)。使用隔离 PostgreSQL、两个先后启动的 Agent Server 进程、真实 Claude Agent SDK 与[本地 Messages 测试服务](../tests/fixtures/messages.ts)。以下联合备份步骤为本机专项演练，未接入常规自动化套件。

1. 从空库启动控制面与节点 A，使用独立的 `NAVI_DATA_DIR` 和 `NAVI_ARTIFACT_DIR`。向本地测试服务发送包含 `file-request` 和随机标记的首轮输入。确认成功后下载 report.md，比对文件内容与数据库记录的 SHA-256。
2. 停止应用写入，使用 `pg_dump -Fc` 备份数据库，复制同批 SDK 工作目录与产物目录。移开原目录，使用 `pg_restore --exit-on-error` 恢复到另一个空库。
3. 用恢复后的库和目录启动新控制面和节点 B，保持模型端点和目标版本不变。确认重新下载的文件内容和摘要一致，启动和下载都未增加模型请求数。
4. 用户发送新一轮后确认 Runtime ID 已改变，恢复来源为 `sdk`，本地测试服务收到包含首轮随机标记的历史。两轮合计三次模型请求，首轮包含文件工具调用。

[租约回归](../apps/control-plane/src/infrastructure/postgres/leases.test.ts)覆盖排队截止与执行槽隔离。[上下文回归](../tests/integration/context.test.ts)覆盖实例强杀、原生记录缺失、工作区缺失或不安全、恢复后继续。全部 242 项单测、56 项集成测试与 93 项浏览器测试通过，Lint、类型检查与构建通过。

本机无 Docker，尚未完成 Compose 冷启动与卷恢复。跨主机存储、真实模型故障切换、真实云端双账号归属与连接恢复仍待验收。不得用本次结果代替真实业务交付验收。

## 2026-12-26 事件触发

FR-03 已验证[通用 HTTP 事件](http-events.md)。隔离 PostgreSQL 下 8 个同键并发请求只返回一个 Run。使用本地控制面、Agent Server、离线执行器和 Chrome 验证认证投递、自动执行、查看结果、刷新和重投。指定 Agent 版本通过本地 HTTP 节点验证，未使用付费模型或第三方 Webhook 服务。

## 文件预览

工作区与产物面板已切换为[只读预览](artifacts.md)。修改通过对话发起，项目提案按完整文件审阅。云沙箱终端保留。下文的手动编辑和逐块应用记录属于历史验证。

## 会话连续性回归

[中断恢复](context.md) 已覆盖首轮强杀、中间轮空闲超时、下一轮补充缺失消息、原生续接去重与 SDK 记录缺失时的文本恢复。有效进展重置空闲计时，默认关闭总时限。Lint、类型检查、构建、50 项单测、16 项串行集成测试及 10 项浏览器测试通过。使用本地 Messages 服务，未请求真实付费模型。参考实现见[源码索引](references.md)。

## 四个工作区联合回归

| 工作区 | 本轮结果 | 验证方式 |
| --- | --- | --- |
| navi-plane-runtime | [每次执行隔离并发布快照](workspace.md) | T08 过期写入与跨实例恢复 |
| navi-plane-context | [历史补充预算和上下文报告](context.md) | 统计字段持久化、事件回放、桌面与窄屏 |
| navi-plane-artifact | [HTML 产物](artifacts.md) | 真实 SDK 与本地 Messages、静态预览、源码、下载和跨会话拒绝 |
| navi-plane-chat | [继续与重新编辑](chat.md#恢复最近一轮) | 草稿保护、幂等回放和并发续发条件检查 |

合并后 Lint、类型检查、构建、60 项单测、18 项串行数据库及 SDK 集成测试、18 项 Chrome 测试通过。长输出用例验证接收 128010 个模拟思考字符后仍能保存完整正文。本轮未调用付费模型，未在 Docker 中验收。

## 交互式 HTML、快照维护与 Agent 注册

三条分支合并后通过 Lint、类型检查、构建、63 项单测、20 项集成测试及 22 项 Chrome 测试。使用独立数据库和真实 deepseek-v4.1-flash 生成计数器 HTML，确认点击、在线编辑、刷新后运行新版。另用两个浏览器页面验证并发写冲突与旧版恢复。自定义 Agent 的版本路由和工具权限使用本地 Messages 服务验证。[维护命令](workspace.md) 仅在临时文件上验证删除。

## Bash 工作台与产物协作

[虚拟 Bash](agents.md#bash-工作台) 集成 just-bash。[HTML 编辑](artifacts.md) 集成 Sandpack 编辑器，支持分栏、本地实时静态预览和按轮引用最新保存版本。真实 DeepSeek 验证了跨轮读写与管道计算，以及模型生成、手动编辑、模型保留修改并追加第三版的完整流程。Chrome 验证了第三版的实际渲染。合并后通过 Lint、类型检查、构建、66 项单测、21 项集成测试和 27 项 Chrome 测试。

后续在有 Docker 的环境复验部署、排空和共享卷恢复。评估产物存储配额。

## 通用沙箱与执行复盘

Task V2 单阶段真实验收已通过。隔离 PostgreSQL 环境中，指定 DeepSeek 模型和杭州云沙箱，取消未产生工具调用的首轮后，在同一任务重试。执行记录包含三次 Bash 和一次文件保存。修复 `clamp.py` 后，`python3 -m pytest -q test_clamp.py` 的一个测试覆盖五个边界断言，退出码为零。下载文件的 SHA-256 与记录一致，核对后提交验收，任务进入 `DELIVERED`，实例确认释放。未覆盖多阶段调度和外部仓库发布。

杭州 AgenticFS 命名卷已通过 `pnpm sandbox:check --live` 双实例顺序重挂载验收。已核对附件、工作区目录、Git 工作树、分支、提交、已修改及未跟踪文件和 SHA-256。两台实例均确认释放。此项使用真实沙箱，未调用模型，也未覆盖并发双沙箱。

启用默认会话沙箱后，已在独立测试目录用真实 DeepSeek 验证只读复盘与 Python 调用。已验证 GitHub 公开仓库目录查询、Hermes 单文件下载及小型整仓归档。Hermes 整仓在首次试验中达到旧下载时限，现按有效下载进展通知控制面，尚未重新验证该大型归档。合并后通过 72 项单元测试、21 项集成测试、28 项 Chrome 测试、Lint、类型检查与构建。

### 2026-12-24 多文件预览验收

真实 DeepSeek 在会话沙箱生成 HTML、CSS、JS 三个文件，通过 `save_file` 从 `/work` 发布。Chrome 验证样式、点击计数和 ZIP 完整性。另用固定 TSX 样例验证 React 状态更新和缺少依赖时的源码回退。现支持独立 TSX/JSX、项目文件定位、Sandpack 多文件编辑、ZIP 导出、项目版本保存、差异对比与恢复。已在隔离 PostgreSQL 上验证 TSX 保存、刷新和运行。

### 2026-12-25 项目增量审阅

隔离 PostgreSQL、Chrome、Claude Agent SDK 与本地 Messages 模拟服务联合验证。手动编辑任务标题并保存 v2，引用该版本后模型工具读取文件并修改样式，确认后生成 v3，预览保留手改标题。另覆盖多文件部分接受、整份拒绝、过期版本、重复应用、跨会话隔离。此次未调用付费模型。
