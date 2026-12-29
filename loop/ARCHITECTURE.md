# NaviPlane 架构演进

[演进规划](ROADMAP.md) · [架构决策记录](ADR.md) · [现有模块与执行链路](../docs/README.md) · [需求与里程碑](../enterprise-agent-infra-requirements.md) · [可靠性红线](LESSIONS.md)

本页用于架构评审和选择下一步改动。每轮评审回答三个问题：哪些边界已经稳定？替换一个实现会影响哪些模块？下一步用什么测试证明耦合已经解除？

## ARCH-023

### 2026-12-29 · 基座稳定性验收 · `a2c2dce`

**执行与交付通过，当前代理环境的在线追踪未通过。** 9 个集成测试文件共 10 项通过，另外 8 个单元及网关测试文件共 65 项通过。下列真实验收单独统计。

| 路径 | 结果与边界 |
| --- | --- |
| 长会话与中断 | 隔离 PostgreSQL、真实 SDK 和模拟模型上游。[上下文回归](../tests/integration/context.test.ts)预置 21 轮，恢复 16 轮，省略 5 轮，其中 15 条回复按预算截短。核对模型实际输入，中断首问仅补一次。另验证过期执行结果被拒、停机排空、同一中断并发续跑只准入一次 |
| 沙箱重建 | 运行 `node --import tsx scripts/sandbox-check.ts --live`。真实 AgenticFS 上先写入再释放实例，第二个实例读取目录和未跟踪文件，核对分支、提交、修改及 SHA-256。已确认两个实例释放及测试文件清理。未验证进程和内存恢复 |
| Task V2 | 真实模型和独立数据库。首轮 255 元，退回并补充 23 元退款后净额 232 元。下载两轮同名文件，哈希与复算均通过。旧轮验收返回 409，第二轮交付。两轮首段正文分别为 4217 和 4380 毫秒，仅作本次记录 |
| 故障诊断 | 本地模拟上游覆盖 401、402、429、503，验证故障分类和脱敏。两轮真实任务均记录 traceId 和耗时，但线上 Langfuse v2 按各自 traceId 查询均为零条，原环境的查看链接接口返回 503 |

### 下一步只验证代理链路

旧版追踪查询 API 返回 410，改用 `GET /api/public/v2/observations` 按 traceId 核验。独立探针启用 Node 环境代理后能生成查看链接，默认导出仍报告 trace.flush_failed。为 OTLP HTTP 导出器显式传入 httpAgentOptions.proxyEnv 后，独立合成追踪成功写入并读回一条 AGENT 记录，未采集输入输出。探针未修改应用。下一步在应用内验证代理与直连、NO_PROXY、内容默认关闭和导出失败不影响任务。不重放已完成任务，不以生成链接代替入库验证。

## ARCH-022

### 2026-12-29 · 沙箱连接与执行观测

- [已绑定实例访问](../apps/agent-server/src/sandbox/access.ts)在 Agent Server 入口装配。服务、预览和卷操作不再导入 E2B。查询已有连接与服务启停分开，保留每次归属校验和写入结果不确定时禁止重放的行为。替换范围限于连接，生命周期、终端和挂载仍有供应商依赖。[契约测试](../tests/unit/sandbox-access.test.ts)覆盖连接丢失、过期版本和写入中断。
- [执行诊断](../docs/langfuse.md)复用内部事件的错误枚举，控制面、Agent 日志和 Langfuse 对同一个模型失败事件给出一致分类。未开启追踪也能从结束日志查看本轮耗时及首段正文耗时。工具多次报告运行中时保留原始追踪起点。
- 本轮验证使用本地 E2B 接口模拟、真实 SDK、模拟模型上游及本地追踪接收端。未连接第二家沙箱或线上 Langfuse。没有新增采集内容、外部依赖或存储字段。

## ARCH-021

### 2026-12-29 · 模块替换成本与页面体验 · `cc700f5`

**保留 Web、Control Plane、Agent Server 和共享协议的布局。先让用户找对交付结果，再收拢沙箱依赖。** 本轮没有发现需要拆服务、建设通用插件平台或重做视觉系统的证据。

### 页面走查

用 Chromium 在 1440×900、390×844 两个视口查看新会话、历史会话、能力中心、任务列表、详情和创建页。分别检查未配置模型与已配置报告助手的状态。复用 ARCH-020 两轮真实模型产物，本轮未重新请求模型。样本未见页面或弹窗横向溢出，未覆盖真机软键盘、长列表和大量已安装技能。

| 顺序 | 用户看到的情况 | 最小改动与验收 |
| --- | --- | --- |
| 1 · 找对结果 | 已交付任务的两份 summary.json 同列，均可下载。[版本列表](../apps/web/src/features/tasks/TaskVersions.tsx)展示轮次、字节和摘要，验收决定在下方历史。点[打开会话](../apps/web/src/features/tasks/TaskBoard.tsx)只传 sessionId。两端进入后等 3 秒，首屏均显示被退回的 255 元，最终 232 元分别在页面纵坐标约 1277 和 1564 像素处 | 在文件行标出最终交付和已退回，保留历史下载。从任务进入时定位最终验收 Run，保留普通会话的阅读位置。补测验收后继续聊天、分阶段验收和最终轮无附件，不能以最新消息或最新文件推断交付 |
| 2 · 找到保存 | 配有可选智能体时，桌面新建任务内容高 580 像素，滚动区高 529 像素。按钮顶部在 793，滚动区底部在 787。手机反而可见 | 让保存操作在弹窗底部保持可见，确认展开高级选项或显示校验错误时不遮挡末项。将「执行上下文」改成「使用哪个会话」，说明输入版本可填订单表日期等实际来源 |
| 3 · 看懂能力 | 能力中心的技能空态提供文件和 GitHub 安装，但未解释安装后谁能用。无配置时下拉框和正文重复提示不可用。新会话右上角同时显示服务在线 | 先补一句适用范围和下一步。区分服务连通与助手可用，保留专业用户熟悉的 MCP 名称，旁注用途。无需增加入口或统计面板 |

会话的蓝白配色、单一输入焦点、示例操作和折叠执行过程值得保留。任务列表的搜索和状态在窄屏排列清楚。视觉层级最弱的是详情页，最终文件和历史文件权重相同，模型版本、短哈希又与结果争夺注意力。把技术标识放进已有详情即可。能力中心空白较多，先验证有技能时的密度，再决定是否改弹窗尺寸。

### 模块能否替换

[架构测试](../tests/unit/architecture.test.ts)约束跨应用导入、浏览器协议入口、领域依赖方向和 SQL 所在层。这些检查能防止越界，但不能证明替换后的行为一致。

| 边界 | 现有证据和更换时要改的位置 | 建议 |
| --- | --- | --- |
| 执行引擎与模型 | [注册表](../apps/agent-server/src/harness/registry.ts)让 Claude、Codex 和离线实现共用运行事件。更换兼容端点与新增执行引擎成本不同。新增引擎仍涉及[配置](../apps/agent-server/src/bootstrap/config.ts)、启动探测和注册。公共协议的 canAdvise 还限制引擎 | 保留显式注册与拒绝错误绑定。第二种引擎确需顾问能力时再验证权限、无工具限制和输出格式，不能只放宽名称判断 |
| 云沙箱 | [会话](../apps/agent-server/src/sandbox/session.ts)已有 Guest 和创建函数，[预览](../apps/agent-server/src/sandbox/preview.ts)也可注入查询。但会话、预览、服务、卷读写和终端仍直接引用 E2B，换供应商需跨文件修改 | 优先在[服务](../apps/agent-server/src/sandbox/services.ts)和卷操作共用的连接处验证替换。用测试实现检查归属不匹配时拒绝连接、只读预览不启动实例、断线不重放命令。保持供应商专有挂载校验，不强求所有能力通用 |
| 交付文件 | [ArtifactStorage](../apps/control-plane/src/infrastructure/files/artifacts.ts)有独立接口，默认实例直接构造本地存储。当前[契约用例](../tests/unit/artifacts-storage.test.ts)直接调用本地工厂 | 出现第二种存储需求再提取共用测试，验证跨会话隔离、不可覆盖和损坏拒读。暂不引入对象存储 |
| 任务规则与数据库 | [任务事务](../apps/control-plane/src/infrastructure/postgres/tasks.ts)同时处理准入、验收、调度与 SQL。[表单](../apps/web/src/features/tasks/TaskBoard.tsx)也推导能否启动。规则变化容易两边不同步 | 保留 PostgreSQL 的锁、版本和幂等校验。下次改准入时对照页面与接口验证预算耗尽、退回、依赖未交付。仅在规则分叉时抽取纯判断，避免新增一套状态机 |
| 前端组件 | [会话](../apps/web/src/features/chat/Chat.tsx)直接使用 assistant-ui 的滚动与消息组件，[文件差异](../apps/web/src/features/workspace/WorkDiff.tsx)依赖 CodeMirror。两者更换成本主要在前端交互 | 保持协议与组件库类型分离。先用已验收轮次定位和文件对比验证行为，暂不包装所有 UI 组件 |

本轮运行架构、执行器边界、沙箱配置与传输、文件存储、Codex、预览代理和网关共 8 个单测文件，46 项通过，1 项大工作区传输未启用。未接入第二家云沙箱或第二种文件存储，替换成本为代码评估。

### 后续验证 · 交付结果定位

已将文件、ZIP 和会话定位绑定到任务的验收记录。复用 ARCH-020 的两轮真实模型记录，桌面与手机视口分别在距顶部约 343 和 298 像素处看到最终净额 232 元。两份同名文件可区分。[浏览器回归](../tests/e2e/tasks.spec.ts)另覆盖验收后继续聊天、在同一会话再次定位、阶段通过及最终轮无附件。未新增数据库字段。

## ARCH-020

### 2026-12-29 · Task V2 减法评审 · `2cd9924`

**结论：暂停扩展。** 一个用户把一件工作交给一个智能体，能检查产物、要求修改并确认最终版本，就足以检验当前核心。本轮只记录评审，不改变运行行为。

### 哪些职责必须保留

沿用 [ADR-030](ADR.md#adr-030)。Task 保存目标、交付要求和验收决定，Session 提供连续上下文，Run 记录一次执行及其产物。普通聊天不能算作任务进度，停止一次执行也不能取消整个任务。默认人工验收时，Run 成功只进入待验收，最终决定须指向用户检查过的那一轮。合并这些职责会让一次成功的重试掩盖前一版被退回的事实。

[现有状态](../docs/tasks.md)可以解释用户现在能做什么。等待前置交付与执行受阻的处理方式不同，待验收与已交付的权限也不同。保留底层状态，列表只需突出当前状态和下一步，原因与执行标识按需查看。暂不增加另一套任务进度或独立时间线。

### 哪些操作值得减掉

| 场景 | 目前的成本 | 最小建议 |
| --- | --- | --- |
| 普通任务首次手动执行 | [表单](../apps/web/src/features/tasks/TaskBoard.tsx)要求再填本轮指令，[执行消息](../apps/control-plane/src/infrastructure/postgres/task-message.ts)已经包含完整任务说明 | 优先验证能否直接按任务说明开始。保留显式启动和可选补充，恢复执行仍需确认范围 |
| 退回修改 | 意见留在历史中，用户要把修改要求再写一次。按[协议](../packages/protocol/src/public.ts)，意见最多 500 字符，指令最多 160 字符 | 先让用户在下一轮输入旁看到原意见。若确有重复录入，再允许显式引用和编辑，超长提示精简，禁止静默截断或自动重跑 |
| 声明输入版本 | 无外部输入时容易填占位值，有版本号也不能证明已检出对应文件 | 先用真实样本观察占位值。暂不改必填协议，也不建设版本管理 |

阶段、依赖、子任务、顾问、定时和自动验收保留已有路径，普通任务无需启用。暂缓团队转派、评论、优先级和多智能体编排。只有出现单人验收无法完成的具体工作，再评估对应能力。

### 一件任务如何验证

用一份固定的三行订单样本生成汇总文件，首轮后由用户补充一条退款并退回，第二轮明确提交修改要求。按原始数据独立复算净额，核对两轮文件与各自 Run 的引用，确认旧轮不能验收、仅新轮交付。记录首次指令是否提供新信息，以及退回后哪些内容需要重写。能用现有流程顺畅完成就不扩展。

本轮在隔离 PostgreSQL 上通过[任务生命周期](../tests/integration/tasks.test.ts)与[智能体指派](../tests/integration/agents.test.ts)回归，[消息组装](../tests/unit/task-message.test.ts)单测通过。指派测试使用真实 SDK 与模拟模型上游。本轮未执行上述真实模型验收。

### 2026-12-29 · 后续验证

真实模型 API 验收确认首轮指令没有新增信息，第二轮重复输入了退回意见。仅调整[任务表单](../apps/web/src/features/tasks/TaskBoard.tsx)，沿用现有执行协议。随后用 Chromium 和真实模型复验，首轮留空直接开始，退回后原样复用意见，手动启动第二轮。下载两轮 summary.json 并复算，净额从 255 元变为 232 元，最终交付第二轮。[浏览器回归](../tests/e2e/tasks.spec.ts)另覆盖编辑、清空和超长指令。输入版本与其他能力维持现状。

## ARCH-019

### 2026-12-29 · Task 核心与模型故障处理 · `cb88071`

按 [ADR-030](ADR.md#adr-030) 将任务目标、智能体版本、执行会话和运行实例分别记录。沿用 PostgreSQL 的准入事务，任务新增两项迁移。上线前先升级全部控制面，再开启新的创建与改派入口。

| 能力 | 已验证的行为 | 限制 |
| --- | --- | --- |
| 智能体指派 | [双节点回归](../tests/integration/agents.test.ts)使用同名不同版本的智能体，核对并发改派幂等、旧版本拒绝、目标节点、模型实际收到的角色、绑定后禁止改派。定时任务允许首次启动时建会话 | 已绑定会话仍需原版本可用。执行者限当前注册表的智能体，未开放跨成员转派 |
| 任务拆分 | [数据库回归](../tests/integration/tasks.test.ts)覆盖跨用户和跨租户引用拒绝、独立取消。手机浏览器验证父子导航与零次执行 | 不隐式继承工作区、依赖或费用上限，父任务不自动验收 |
| 模型故障及预算 | [模型错误](../tests/gateway/failures.test.ts)覆盖访问、计费、限流、服务异常的脱敏回传。终态分项低于流式统计时暂停有预算的任务。agentgateway v1.8.1 复跑包含双实例 PostgreSQL 预算实验 | 仍使用原模型路由。SDK 可能自行追加请求，响应后结算可能超额，任务阈值只控制后续准入 |

**验证环境**　311 项单元测试、62 项集成测试、26 项网关测试、22 项浏览器测试、类型检查、Lint 和 Web 构建通过。真实 SDK 与网关使用本地模拟模型。未验证真实供应商账单、双云账号和双物理主机，未运行 Compose。

## ARCH-018

### 2026-12-29 · 调度与任务推进复核 · `604faf6`

[ARCH-017](#arch-017) 的三项本地改动已完成。沿用现有 PostgreSQL 租约、任务行锁和结构化日志，无需迁移或切换协议。跨账号和跨物理主机验收仍待外部环境。

| 变更 | 复核与边界 |
| --- | --- |
| [提前预留](../docs/scheduling.md#慢节点与提前派发) | 按 ARCH-017 的本地 HTTP 条件，立即响应与延迟 3 秒的候选并存时，首批候选耗时 44、50、52 ms，原先为 2009、2000、2023 ms。未计入发现节点、预留事务和模型调用。40 ms 是收集相近响应的初值。容量竞争时允许继续原探测，最长仍等到原期限，失败与取消均不重放命令 |
| [分阶段耗时](../docs/scheduling.md#调度耗时) | 在双控制面故障演练中观察到 run.schedule 和 run.execution，按 runId 和 fence 区分领取尝试。累计排队年龄与本次预检耗时分开记录。后续可按部署环境聚合分位数 |
| [Task V2](../tests/integration/task-scheduling.test.ts) | 同一进程创建两个调度器，60 条任务逐一核对仅一次执行。第一条等待 Session 锁时，另一条处理链能连续两批各推进 6 条。释放锁后混入自动验收，摘要不符保留人工验收。两个并发处理链同时被阻塞的场景仍需监测 |

**调度采样**　单机独立 PostgreSQL，60 个不同会话的任务同时满足调度条件，每秒轮询一次。从首轮前的数据库时间到对应 Run 创建时间，单调度器 5 批完成，P50 为 2126 ms，P95 为 4880 ms。双调度器共用进程和连接池，3 批完成，P50 为 1046 ms，P95 为 2469 ms。各采样一次，未执行模型，结果仅反映准入等待，不能外推到多机吞吐量。

**验收**　独立依赖目录和空库复跑通过 308 项单元测试（含两项 500 MiB 用例）、62 项数据库及集成测试、Lint、类型检查和 Web 构建。首次复用数据库时批量测试遗留取消后的待检查记录，已限制验收样本并断言无遗留。跨目录链接依赖时 Bash 工作进程相关用例失败，改用独立依赖目录后通过，未放宽工作进程权限。缺少 NAVI_TEST_DATABASE_URL 时 test:pool 已验证提前退出。本轮未跑 Compose、真实云交接或真实模型。

## ARCH-017

### 2026-12-29 · 基座再评估 · `475045d`

**结论**　继续使用 PostgreSQL 协调控制面与执行节点，保留 Task、Session、Run 的独立生命周期。当前证据支持单机多进程故障恢复。跨账号、跨物理主机的生产交接仍待实测。对比 [ARCH-016](#arch-016) 的 `43d180a`，11 个变更文件仅涉及 Web 展示、浏览器测试和文档，后端及协议未变。

| 优先级 | 发现与影响 | 下一步及通过条件 |
| --- | --- | --- |
| P0 外部验收 | 同机不同数据根能验证候选选择，不能证明两台主机能访问同一份持久化数据。凭据标识不同也不能单独证明云账号独立 | 按[交接验收](../docs/workspace.md#双主机交接验收)分别核对 AgenticFS 工作树、检查点和 SDK 历史。附独立主机与账号证据，错误凭据拒绝且不消耗领取权，原凭据只领取一次，校验内容和实例释放记录 |
| P1 优先开发 | [工作区预检](../apps/control-plane/src/modules/runs/agent-client.ts)等待所有候选返回。慢节点会延迟已有可读节点的续聊，并占用[控制面四个并发名额](../apps/control-plane/src/modules/scheduling/worker.ts)之一 | 先分开记录排队、能力探测、工作区预检和派发耗时。在有可用容量的 ready 节点出现后，限制等待其他候选的时间。保留[事务内复核](../apps/control-plane/src/infrastructure/postgres/leases.ts)，容量被抢占或仍有未知候选且无可用节点时继续排队。覆盖慢节点、全忙、全拒绝、取消与双控制面竞争 |
| P1 Task V2 | [任务推进](../apps/control-plane/src/infrastructure/postgres/tasks.ts)按任务版本、依赖与预算准入。每个控制面约每秒最多处理一次定时准入或自动验收，每次只锁一条任务。集中到期时两类操作会争用处理机会 | 用 60 条独立到期任务混入待验收任务，分别测单、双控制面的等待分布。另锁住一条 Session 验证无关任务进展，核对每个阶段只提交一次、撤权后不派发。先测量再决定是否批量领取 |
| P2 维持暂缓 | 进程、内存、临时依赖和执行到一半的命令不随沙箱迁移 | 保持结果未知时禁止自动重放。持久化工作区与历史恢复继续按 P0 验收 |

**慢节点复现**　直接调用 `checkWorkspaces`，传入已有工作区版本。使用本地 HTTP 服务模拟匹配 runtimeId 的 ready 回执。单个立即响应的候选耗时 34、14 ms。增加一个延迟 3 秒响应的候选后，三次分别为 2009、2000、2023 ms，结果均为 ready 与 unknown。这里只测了预检函数，不含能力探测、数据库、模型或真实云网络。建议回归用事件顺序断言快节点可先派发，无需等待慢节点超时，同时确保不会提前判定工作区丢失。

**执行器边界**　Claude SDK 提示直接许可的工具不会触发 canUseTool。[适配器](../apps/agent-server/src/harness/claude/claude.ts)在构造允许列表时排除了受审批的外部工具。本轮未发现受审批工具被直接许可的证据。升级 SDK 或更换执行器时应验证相同的拒绝、取消与批准行为，尤其检查拒绝后外部调用次数为零。

**测试入口**　首次运行只设置了 DATABASE_URL，数据库用例被跳过，Vitest 还收集了仓库内 .local 下的 pnpm 缓存副本。该轮不计入结果。复跑显式指定 NAVI_TEST_DATABASE_URL 指向隔离 PostgreSQL，并排除 `**/.local/**`。建议让 test:pool 缺少测试库时直接报错，限定测试发现路径。

**本轮结果**　隔离库及集成回归 60 项、架构与执行器边界等单元测试 43 项，共 103 项通过。覆盖双控制面重启、过期写入、工作区交接、任务推进、调度选择和审批。未执行真实双账号、双物理主机、真实模型长会话或 Compose 验收。

## ARCH-016

### 2026-12-29 · 基座 P0 实施复核 · `43d180a`

对应 [ARCH-015](#arch-015) 的三个问题。下表区分已执行的验收和仍缺少的外部条件。

| 项目 | 已完成与证据 | 剩余边界 |
| --- | --- | --- |
| P0-1 派发前核对工作区 | `0eb8564`、`2010da2`。按 [ADR-029](ADR.md#adr-029) 在派发事务外预检。同机双节点使用不同数据根，唯一在线节点缺失快照时，Run 以 workspace_missing 结束，runtimeId 为空，模型请求数不变。可读节点重新上线后显式发起新一轮，模型仅收到一次请求，标记文件一致。见[实例池回归](../tests/integration/pool.test.ts) | 预检不读取整个文件树，派发后仍须校验。无法判断时保持排队，不自动重放。升级需排空并同步切换至 workspace-v6-preflight |
| P0-2 归属与恢复 | `237238c`、`c4d6081`。适配器在云端请求前复核归属。隔离库验证异凭据拒绝、同主机拒绝、并发仅一次领取、SDK 历史复用和目录缺失。单账号禁止公网实测两个云实例先后创建、只读附件校验、发布并恢复 /work，两个实例均确认释放 | 本次只有一台主机和一套云凭据。真实双账号、双主机共享存储以及 AgenticFS 原工作树交接仍待[外部验收](../docs/workspace.md#双主机检查点sdk-历史与异凭据拒绝)。新命令只用于独立测试库 |
| P0-3 长会话与执行器 | `6dc4ced`、`d2654de`。Claude SDK 使用 PostgreSQL 预置 21 轮，Codex App Server 0.180.0 通过 LiteLLM 1.115.1 使用等价历史窗口。核对本地模拟上游的请求，两者均补入 16 轮，省略 5 轮，15 条回复未完整补入。另验收授权、取消、最近输入量及[手机刷新回显](../tests/e2e/messages.spec.ts) | 21 轮是可重复的固定样本。真实模型另行通过 Claude SDK 两轮流式续聊和产物校验。未验证持续 21 轮真实推理或真实 Codex 上游 |

合并验证通过 305 项单元测试（含两项 500 MiB 用例）、60 项 PostgreSQL 集成测试、18 项浏览器回归、Codex App Server 联测、真实模型两轮测试、Biome、类型检查和 Web 构建。首次并发跑大文件时一项 Bash 测试超时，降至两个 worker 原断言通过。首次数据库回归期间合入了新模块，旧进程未加载新导出，固定合并版本后使用空库全量复跑通过。未执行 Compose。

下一次评审重点核对 P0-2 的外部证据。先确认主机和账号确实独立，再分别核对异凭据拒绝、原凭据恢复、SDK 原生历史、文件内容和云端释放记录。工作区交接命令不会迁移生产数据。

## ARCH-015

### 2026-12-29 · 底层基座专项评审 · `6b7e06c`

**首要缺口是接管节点能否读取会话数据。** 现阶段优先保障已确认的状态可恢复、未知结果不重放。暂停新增业务编排、SDLC 和 IM 功能，保留已有功能维护。下次评审先核对以下 P0 的证据变化。

#### P0-1 调度与工作区可达性

- **观察** 在隔离 PostgreSQL 和同机双 Agent Server 上，复用[实例池测试](../tests/integration/pool.test.ts)的双会话与本地 Messages 服务。前两轮分别成功后强杀左节点，临时移走测试数据根目录下左会话的 UUID 目录，显式提交该会话下一轮。Run 记录了右节点的 runtimeId 并进入 FAILED，模型请求仍为两次。对照组共享目录可读时右节点能续接并读回标记文件。该故障注入模拟挂载缺失，未使用两台物理主机。
- **原因与影响** [健康探测](../apps/control-plane/src/modules/scheduling/registry.ts)检查协议与能力，[派发事务](../apps/control-plane/src/infrastructure/postgres/leases.ts)检查容量、沙箱和 AgenticFS 归属。普通快照依赖所有节点共享同一绝对路径的 NAVI_DATA_DIR。[执行端](../apps/agent-server/src/workspace/workspace.ts)取得派发许可后才校验具体版本。目录缺失时能阻止空白续聊，但仍消耗本轮执行机会。未发现误写或自动重放。
- **建议验收** 两个配置相同的节点分别使用可读与缺失的快照目录。只允许能读取指定版本和检查点的节点接管。全部不可读时给出可诊断原因，模型调用为零。恢复存储后验证原文件和上下文。预检不得持有数据库事务跨网络等待，派发后仍要校验，结果不明时禁止重发。复用[缺失、损坏与恢复回归](../tests/integration/context.test.ts)。

#### 六项基座核对

状态只覆盖表中所述场景。🟢 有真实组件实测，🔵 已实现待指定环境验证，🟡 尚有能力缺口，🔴 未实现。各行按剩余风险排序。

| 模块 | 已核对的行为 | 仍需证明 |
| --- | --- | --- |
| Scheduler 🟡 | [负载选择](../apps/control-plane/src/domain/scheduling.ts)取节点负载与数据库预留的较大值。双控制面重启和全池离线恢复通过 | P0-1 先验证存储可达性，再量测并发排队和公平性 |
| Workspace 🟢 | 禁公网模式下发布 /work 检查点，释放原实例，新实例逐字节读回文件。两次只读 /input 原件 SHA-256 均一致 | P0-2 使用独立主机验证共享目录与 AgenticFS 原工作树，分别核对 SDK 历史和业务文件 |
| Sandbox 🟢 | [云端实测](../scripts/workspace-live.ts)的两个新实例都通过临时标记准备与复核，环境摘要一致，均确认释放 | P0-2 双账号错配拒绝、原账号恢复、真实依赖安装及重连。保留未知写入者隔离 |
| Session 🟢 | [真实模型两轮](../tests/provider/live.test.ts)验证流式输出、SDK 原生续接和 save_file 精确写回随机码。本地服务验证中断原问题只补入一次 | P0-3 超过 16 轮及 48 KiB 补充预算后核对实际模型输入、省略统计和 UI。两轮通过不覆盖长会话压缩 |
| Harness 🔵 | [注册与选择](../apps/agent-server/src/harness/registry.ts)按目标绑定。Claude 使用原生记录，Codex App Server 临时线程依赖平台历史 | P0-3 同一输入分别验收取消、工具审批、恢复和用量。此次未运行真实 Codex |
| Run 🟢 | [强杀和重启](../tests/integration/acceptance.test.ts)、[过期写入拒绝](../tests/integration/fencing.test.ts)、[续接去重](../tests/integration/continuation.test.ts)通过。已派发失联进入 INTERRUPTED | 跨主机断链时同时核对租约、已确认文件与外部副作用。恢复仅承诺从已确认状态开始新一轮 |

#### 其余基座与证据范围

- P1 [模型网关](../docs/model-gateway.md) 🔵 补取消传播、故障和预算隔离。直连实测未经过网关。[能力管理](../docs/capabilities.md)和[身份](../docs/identity.md) 🔵 已有工具授权与租户隔离回归，补跨账号凭据轮换与撤权。
- P1 [可观测性](../docs/langfuse.md) 🔵 本地采集器验证链路关联与脱敏，补真实后端故障演练。[评测](../docs/verification.md) 🟡 已有命令和产物证据，缺跨版本、跨执行器的统一质量基线。
- P2 扩容 🟡 固定注册表支持多实例。[工作循环](../apps/control-plane/src/modules/scheduling/worker.ts)每个控制面最多同时处理四个执行，扩容前测量排队时间、租约续期延迟和吞吐。
- 本次 Lint、类型检查和构建通过。限定 tests/unit 运行 293 项通过，默认跳过的两个 500 MiB 用例另开 NAVI_LARGE_WORKSPACE_TEST=1 补跑通过。隔离 PostgreSQL 17 下 28 个文件共 59 项通过，覆盖 tests/integration 和 leases、events 两组存储测试。SDK 集成使用本地模拟上游，500 MiB 测试使用本地脚本。
- 真实模型与云沙箱分开验收。云端使用独立测试库及 --checkpoint-only，单次进程不加载 AgenticFS 配置，保留禁止公网策略。未做真实模型驱动的云端端到端、双主机、满载、浏览器或 Compose 验收。

## ARCH-014 Task 与执行记录分离

按 [ADR-017](ADR.md#adr-017) 显式创建任务。`tasks` 保存业务目标，`task_runs` 按轮次连接执行和人工决定，`task_receipts` 保存去重依据。任务从未执行到交付有独立的生命周期。执行器和调度器无需感知任务验收状态。查阅[接口和迁移说明](../docs/tasks.md)。

## ARCH-013 并行任务与交付边界

并行任务通过一次数据库事务创建两个独立会话，共享目标和 Git 基准提交，分别持有运行租约、工作目录和执行状态。回执按工作区、租户、用户和请求编号查询。浏览器刷新后优先核对已有记录，未确认时仅允许人工确认原请求。两个工作树隔离文件，外部服务副作用仍需逐项授权。

任务中心查询已持久化的执行记录。验证结论应指向实际命令、退出码、产物和版本。缺少证据时保留未验证状态。Git 凭据留在可信工作树操作端。真实双沙箱、双账号、跨主机交接和生产部署验收仍待完成。

## ARCH-012 持久卷的归属与写入时机

2026-12-28 · [ADR-027](ADR.md#adr-027) · [部署与升级](../docs/scheduling.md#持久卷存储归属)

工作区在派发事务中固定存储归属，计算实例释放后仍受约束。Run 在首次访问 AgenticFS 实例前取得写入权。未发出许可时，解析失败、模型报错或取消不会导致会话无法续聊。许可结果不明时保留写入保护。

隔离 PostgreSQL 与本地 Agent Server 已验证同一会话连续两次解析失败后仍无写入者和实例。模拟节点覆盖密钥轮换与释放后的错误归属拒绝。真实多账号、独立只读挂载和跨主机恢复仍待验收。现有目录继续使用 Session UUID，未开放多会话并行写入。

## ARCH-011 Agent 执行环境

2026-12-28 · [ADR-024](ADR.md#adr-024) · 云端 Bash 已接入[首版检查与准备](../docs/environment.md)，真实云端验证待执行

Environment 描述 Agent 使用工具需要满足的条件。业务方定义如何准备和验证，平台约束权限并记录结果。Workspace 可跨实例保留文件，替换 Sandbox 后仍需重新验证执行条件。生成代码可以交给外部微服务运行，业务服务自行管理数据、计算资源与任务状态。

当前 [工具装配](../apps/agent-server/src/tools/runtime.ts)和[云端沙箱](../apps/agent-server/src/sandbox/session.ts)共用准备流程，未配置时维持原行为。真实项目仍需验证依赖安装和换机复核。

## ARCH-010 云端工作区

2026-12-28 · [ADR-022 至 ADR-024](ADR.md#adr-022) · [接口与运维](../docs/workspace.md)

Workspace 持有归属、状态和来源，Session 持有会话与检查点指针，Run 持有执行权，Sandbox 提供可回收的计算。控制面在数据库事务中绑定和校验，文件服务只处理版本内容。当前仍依赖会话命名空间和单写锁。跨会话复用、并行写入和跨存储迁移尚未开放。

按 [ADR-025](ADR.md#adr-025)，新会话统一以 `/work` 为工作根。快照模式提交成功命令的文件，持久卷模式直接保留变更。运行时只同步附件，手动离线副本只供读取。旧双目录目标通过原指纹续接。

回归入口为 workspace-catalog、schema-migrations、cloud-git、workspace-io、sandbox-transfer 和浏览器 workspace 测试。杭州 AgenticFS 命名卷已通过[真实云端验收](../docs/workspace.md#跨实例验收)，覆盖实例释放、重新挂载和未提交修改。

## 当前基线

2026-12-28，基于 main `5ee4e57`，详见 [ARCH-009](#arch-009)。V1 保留 Web、Control Plane、Agent Server 和 PostgreSQL。下一步先验证跨实例恢复和存储边界，再用真实需求决定替换哪个实现。历史判断以各节注明的基线为准。

| 交互 | 谁负责 | 替换实现时必须保持的行为 |
| --- | --- | --- |
| Web → Control Plane | Web 提交请求并消费 REST/SSE，控制面确认提交并提供历史 | 未收到响应时可查询原提交。断线不取消 Run，重连按已应用的序号恢复 |
| 外部系统 → Control Plane | [HTTP 事件](../docs/http-events.md)通过账号认证，与 Web 共用 Run 准入事务 | 同一用户、来源和事件 ID 重投相同请求返回原回执。正文或目标冲突返回 409 |
| Control Plane → PostgreSQL | 控制面编排，数据库事务决定执行授权与结果发布 | 同一 Session 至多一个活跃 Run。过期租约或旧执行代次不能发布结果 |
| Control Plane → Agent Server | 控制面选择实例并派发，实例校验身份、容量与 Runtime ID，返回 NDJSON | 派发后失联按中断处理，不自动重放可能产生副作用的请求 |
| Agent Server → Harness 与工作区 | 实例运行工具并准备候选快照，控制面提交生效指针 | 已确认的工作文件独立于最终答复保留。恢复范围如实显示，不重跑命令 |

### 2026-12-26 执行可靠性复核

基于 `ad33a07`，在独立工作区整合至 `f03ce3b`。部署和恢复步骤见[调度文档](../docs/scheduling.md#云沙箱停止未确认)。

- [ADR-007](ADR.md#adr-007) 由 PostgreSQL 在取得行锁后校验 Run 写入资格（`2b9bcc3`）。替换存储时须复现等待跨越租约到期的测试，并保持先锁 Session、再锁 Run 的顺序。
- [ADR-008](ADR.md#adr-008) 将 Run、终端和服务的写入占用与短期管理预约分开（`cbad513`、`1e9cab8`、`423285e`、`047b9fe`）。替换沙箱提供方须能区分进程退出和连接断开，按实例核实状态。无法确认时隔离写入，禁止自动重放。
- 211 项单测、46 项隔离 PostgreSQL 集成测试、78 项 Chrome 测试通过。最后调整断连后的状态提示后，另复测 14 项终端与沙箱测试及 11 项浏览器测试。SDK 使用本地服务替身，未验证真实云端和付费模型。

## ARCH-001

### 优先实施工程目录与协议分层

**第一阶段已完成 · [ADR-004](ADR.md#adr-004)**

- 保留三个应用入口，调整应用内部目录，更新测试、动态导入、Bash 子进程、环境配置、数据库迁移与维护脚本的相对路径。
- 浏览器只导入 [公开协议](../packages/protocol/src/public.ts) 和 [Run 事件](../packages/protocol/src/events.ts)。[执行协议](../packages/protocol/src/internal.ts) 留在服务端，原包入口继续兼容。
- [边界回归](../tests/unit/architecture.test.ts) 随 `pnpm test` 执行。变更模块归属时同步核对包导出、运行时资源和架构链接。

**2026-12-25 验收**　提交 `refactor(architecture): organize workspace modules and isolate protocol entry points`。Lint、类型检查和 Web 构建通过，构建保留大分包与第三方 use client 警告。111 项单测、32 项隔离 PostgreSQL 集成测试和 49 项 Playwright 测试通过。SDK 使用本地 Messages 测试服务，未调用真实模型供应商，未验证 Docker Compose。

## ARCH-002

**已完成 · [ADR-002](ADR.md#adr-002)**　默认模型的能力版本参与选择、会话绑定和派发。复现时两个同模型节点的 Bash 配置不同，旧 ref 相同。现以双节点 SDK 本地 Messages 请求核验真实工具列表，并覆盖注册顺序、节点离线、旧记录与浏览器选择。见[调度测试](../tests/unit/registry.test.ts)和[实例集成](../tests/integration/agents.test.ts)。

## ARCH-003

**已完成 · [ADR-003](ADR.md#adr-003)**　平台工作区版本、原生恢复引用、已确认的工作文件检查点分别管理。历史兼容策略已由 [ADR-005](ADR.md#adr-005) 修订。新版本使用 [Claude 适配器](../apps/agent-server/src/harness/claude/workspace.ts) 处理原生记录，只有有效租约的成功事务才能推进指针。升级前请阅读[备份与回滚](../docs/workspace.md#升级与恢复)。

**历史验收（ab72b5d，兼容策略调整前）**　Lint、类型检查和构建通过。116 项单测、34 项集成测试、49 项 Playwright 回归通过。覆盖旧快照续接、无原生历史、非 UUID 引用、跨实例恢复、过期写入和清理。SDK 使用本地 Messages 服务，未接入外部模型供应商，未执行 Docker Compose 或生产回滚演练。

## ARCH-004

**已完成 · [ADR-005](ADR.md#adr-005)**　移除旧会话指纹、目录和数据库转换路径。旧库拒绝启动，保留原数据。新部署使用独立空库与空工作卷，参见[重建说明](../docs/workspace.md#升级与恢复)。

**验收**　Lint、类型检查、构建、118 项单测、34 项集成测试和 49 项浏览器测试通过。对调整前的隔离库启动控制面，确认拒绝启动且 PostgreSQL 导出的结构和数据未改变。SDK 使用本地 Messages 服务，未验证外部供应商及 Compose。

### 2026-12-26 派发与执行边界

[ADR-011](ADR.md#adr-011) 将 HTTP、NDJSON 和拒绝回执校验移入 [Agent 客户端](../apps/control-plane/src/modules/runs/agent-client.ts)。执行编排仍负责租约、超时和事件持久化。替换传输层须保留明确未启动、事件流、结果未知三种处理路径。进程排空和隔离 PostgreSQL 测试覆盖正常执行、拒绝、错误回执和失租。

### 2026-12-26 数据库启动边界

[ADR-012](ADR.md#adr-012) 将迁移执行与版本核对从 Store 提取出来。控制面只有在全部迁移成功后才能接收请求和领取任务。回归见 [schema-migrations.test.ts](../tests/integration/schema-migrations.test.ts)。

本轮在 `eed57ff` 基线上验证 ADR-011 和 ADR-012。Lint、类型检查、构建、212 项单测、51 项隔离 PostgreSQL 集成测试和 80 项浏览器测试通过。使用本地服务和测试数据，未执行真实云端、付费模型或 Docker Compose 部署验收。

## 2026-12-26 整体架构评估与优化

**结论**　保留 pnpm Workspace、三个应用和一个权威数据库。当前边界适合 V1。调度策略可独立修改，执行适配器可在组装时替换。更换整套 SDK、沙箱提供方或数据库仍需跨模块改动。评估采用的标准是替换实现时调用方能否保持不变，以及能否用相同测试验证行为。

| 维度 | 评估依据 | 本轮处理 |
| --- | --- | --- |
| 工程结构 | Web 只消费公开协议和事件，内部执行协议留在服务端。共享协议集中在 packages/protocol | [导入检查](../tests/unit/architecture.test.ts)新增领域层、基础设施和执行入口的依赖约束 |
| 模块划分 | 负载比较可以独立验证。容量授权必须看到事务内的最新预留 | `2d86db8` 提取[选择策略](../apps/control-plane/src/domain/scheduling.ts)，将技能偏好及活跃状态的 SQL 移出 HTTP 层 |
| 模块交互 | [派发客户端](../apps/control-plane/src/modules/runs/agent-client.ts)区分明确拒绝与结果未知。入口重投不能导致执行重放 | `a515d4f` 统一 Web 和事件的准入及回放。来源仅用于展示和去重，Basic 账号具有该用户完整权限，自动化宜用独立账号。见 [ADR-013](ADR.md#adr-013) |
| 核心模块替换 | 附件提取、取消和执行事件可共享。模型凭据及版本匹配由服务端控制 | `89ff214` 将具体实现选择移到 [Harness 注册表](../apps/agent-server/src/harness/registry.ts)，[Runner](../apps/agent-server/src/execution/runner.ts) 可注入其他适配器。见 [ADR-014](ADR.md#adr-014) |

### 沙箱清理路由复核

[ADR-015](ADR.md#adr-015) 已将[沙箱检查、休眠和销毁](../apps/control-plane/src/modules/sandboxes/lifecycle.ts)与原 Agent 版本分开。原版本离线时，同一提供方配置的节点可接手清理，不能借此唤醒或续聊。旧记录和密钥轮换按[升级说明](../docs/scheduling.md#agent-下线后的沙箱清理)处理。E2B SDK 仍是具体实现，跨提供方替换尚未验证。

### 剩余耦合与优先级

| 优先顺序 | 当前影响 | 下一步与验收条件 |
| --- | --- | --- |
| 1. Harness 和 Web 能力 | 工具与 MCP 已独立于 Claude 注册，追踪仍依赖 Claude 上下文统计类型。[Web](../apps/web/src/features/chat/targets.ts) 已读取 Harness 名称，但 boundTools 仍推导工具列表，可能与执行端不一致 | 公开实际可用能力。第二种实现需通过同一套流式输出、停止、文件提交测试，并核对界面和实际发给模型的工具 |
| 2. PostgreSQL | [存储入口](../apps/control-plane/src/storage.ts) 已隔离 SQL。锁、迁移及通知依赖 PostgreSQL | 更换实现时保留会话锁序和原子发布，验证失租拒写、事务回滚、跨实例订阅和快照回放一致性 |

### 验证范围

Lint、类型检查、构建、220 项单测、54 项集成测试和 84 项浏览器测试通过。使用独立 PostgreSQL 和本地服务。[事件测试](../tests/integration/http-events.test.ts)覆盖并发重投、身份隔离、实际派发正文和目标。另用离线 Harness 在浏览器核验自动执行、结果显示、刷新与去重。Claude SDK 使用本地 Messages 服务验证，未验证付费模型、真实云沙箱、Qoder 或 Docker Compose 部署。

### 2026-12-26 工具注册复核

在 `db4656d` 基线上落实 [ADR-014](ADR.md#adr-014) 的工具边界。五处 Claude SDK 注册收敛到[一个适配器](../apps/agent-server/src/harness/claude/tools.ts)。[架构测试](../tests/unit/architecture.test.ts)检查工具和能力模块没有导入 Claude SDK、Harness 或使用 Claude 调用标识。接口支持直接调用和文本结果，第二种真实 Harness 的权限回调、流式事件与原生恢复仍待验证。

Lint、类型检查、构建、230 项单测、54 项隔离库集成测试及 87 项浏览器测试通过。测试使用本地 Messages 服务和实际 Claude SDK，未调用付费模型。

### 2026-12-26 PostgreSQL 读写边界复核

基于 main `d643db7` 的独立分支 `refactor/store-queries` 以 `19b2fde` 落实 [ADR-016](ADR.md#adr-016)。公开查询、执行输入、工作区和事件分别按用途提供接口，查询模块与写事务共享[权限及租约条件](../apps/control-plane/src/infrastructure/postgres/guards.ts)。SSE 重连只读取状态和序号。此阶段保留的写事务随后按 [ARCH-005](#arch-005) 拆分。

Lint、类型检查、构建、231 项单测、54 项隔离 PostgreSQL 集成测试及 89 项浏览器测试通过。未验证三个独立分支组合、真实云资源或付费模型。

## ARCH-005

**已完成 · [ADR-009](ADR.md#adr-009)**　原分支基线 `2804563`，整合时沿用 ADR-016 的公开查询和执行输入分离。控制面经 [storage.ts](../apps/control-plane/src/storage.ts) 访问持久化操作。修改某一条规则时，可按下表找到对应入口。

| 行为 | 规则或入口 | 持久化责任 |
| --- | --- | --- |
| 实例选择 | [scheduling.ts](../apps/control-plane/src/domain/scheduling.ts) | [leases.ts](../apps/control-plane/src/infrastructure/postgres/leases.ts) 在派发事务中读取负载，处理过期、满载与授权 |
| 提交与重试 | [submission.ts](../apps/control-plane/src/domain/submission.ts) | [提交事务](../apps/control-plane/src/infrastructure/postgres/submission.ts) 先核对历史回执，再检查占用与版本 |
| 模型输入 | [sources.ts](../apps/control-plane/src/domain/sources.ts) | [run-input.ts](../apps/control-plane/src/infrastructure/postgres/run-input.ts) 提供归属受限的文件读取和会话上下文 |
| 步骤与发布 | [guards.ts](../apps/control-plane/src/infrastructure/postgres/guards.ts) | [progress.ts](../apps/control-plane/src/infrastructure/postgres/progress.ts) 原子保存步骤和检查点，[completion.ts](../apps/control-plane/src/infrastructure/postgres/completion.ts) 原子提交结果和版本指针 |
| 沙箱与终端 | [sandbox.ts](../apps/control-plane/src/domain/sandbox.ts) | [沙箱操作](../apps/control-plane/src/infrastructure/postgres/sandbox.ts) 维护实例归属、占用令牌与续租 |

**整合验收**　以 `d643db7` 的技能包功能为基础，整合 ADR-009、ADR-014、ADR-015 和 ADR-016。技能资源读取经统一工具注册，节点同时声明技能包和沙箱管理能力。对照 ADR-009 整合前的代码，PostgreSQL 模块的 135 种 SQL 模板内容一致，数据库时钟表达式由四个操作模块分别声明。Lint、类型检查、构建、241 项单测、54 项隔离 PostgreSQL 集成测试和 89 项浏览器测试通过。未验证付费模型、云沙箱、Qoder 或 Docker Compose 部署。

## ARCH-007

### 2026-12-26 Cloud Agent 交付能力复核

基线 `973aff2`。现有 Session、Run 和 Runtime 分离继续有效。平台可以回放公开事件和恢复已确认的文件。已派发的 Run 失租后按中断处理，事件回放不代表恢复任意工具调用。下一阶段优先核实资源归属与恢复行为。Task 的架构方向已采纳，实施等待真实任务。

| 优先级 | 事项与当前证据 | 下一步与验收标准 |
| --- | --- | --- |
| P0 本地已修复 | 同版本异配置节点曾收到错误派发。[ADR-018](ADR.md#adr-018) 已覆盖派发、接收、连接缓存与写回 | 按 [LP-022](ISSUES.md#lp-022) 在真实双账号环境复核原实例恢复、清理及计费 |
| P1 近期 | [上下文恢复](../apps/agent-server/src/harness/claude/context.ts)依赖原生记录及有限历史，跨实例和真实环境仍需验收 | 双实例演练刷新、节点退出、原生记录缺失和中断后续聊。逐项核对模型请求、持久化历史、工作区和页面提示。真实模型与云沙箱单独留证 |
| P1 近期 | [Web 工具展示](../apps/web/src/features/chat/targets.ts)和[执行端注册](../apps/agent-server/src/harness/claude/tools.ts)分别维护能力信息 | 比对界面、模型请求和实际授权。覆盖技能资源、禁用工具、项目模式、MCP 拒绝和一次性批准。区分可发现与可直接执行 |
| P1 等待场景 | [执行成功](../apps/control-plane/src/infrastructure/postgres/completion.ts)与[人工采纳](../apps/control-plane/src/infrastructure/postgres/projects.ts)已有独立记录 | 按 [ADR-017](ADR.md#adr-017) 在首个真实任务中关联产物、验证证据和人工决定。先验证阶段等待与恢复，不自动重放结果未知的操作 |
| P1 按需 | [Agent 配置](../apps/agent-server/src/bootstrap/config.ts)包含环境策略，[Claude 适配器](../apps/agent-server/src/harness/claude/claude.ts)仍负责工作区、沙箱与工具组装 | 用真实项目或第二种实现确认 Environment、Sandbox Provider 和 Harness 的公共边界。以授权、取消、文件发布和恢复契约测试证明可替换性 |

保持 TypeScript、PostgreSQL 和现有三应用部署。仅在真实任务暴露等待、恢复或容量瓶颈后评估更细粒度调度、Temporal 或外部队列。具体顺序见[路线图](ROADMAP.md)。

<a id="arch-008"></a>
## ARCH-008

### 2026-12-26 从单项能力验收到故障后的完整恢复

基线 `f216a97`。本轮审阅代码和已有验收记录，未重跑云端或付费测试。本轮已采纳[恢复验收](ADR.md#adr-019)、[模块替换](ADR.md#adr-020)与[模型网关准入](ADR.md#adr-021)三项决策。具体实施和验收进度单独跟踪。

**判断**　三个应用的部署边界适合当前规模。Session 保存用户关系和版本引用，Run 持有一次执行的授权，Runtime 提供可失效的执行能力，沙箱可按独立策略回收。下一阶段的关键问题是，替换任一执行节点后，用户还能继续哪些操作，哪些结果需要人工核实。

与 [ARCH-007](#arch-007) 相比，已有实例的归属核验、预览跳转和工具展示已经落地。Web 和 Claude 适配器共用[内置工具选择规则](../packages/protocol/src/public.ts)，服务端根据受信配置独立授权。[M08 验收](../docs/m08-acceptance.md)已有数据库迁移、文件校验、真实技能读取和审批记录。[M09 实验](../docs/model-gateway.md)已验证真实模型续接及文件保存。仍缺少将这些能力放在同一次节点故障中验证的证据。

#### 哪些边界可替换

| 边界 | 已有能力 | 替换成本和下一步 |
| --- | --- | --- |
| Web 与触发入口 | REST、SSE、HTTP 事件，提交和执行分离 | 较低。新增入口沿用身份、幂等、恢复游标和取消语义 |
| Control Plane 与 Runtime | [节点选择](../apps/control-plane/src/domain/scheduling.ts)与[事务授权](../apps/control-plane/src/infrastructure/postgres/leases.ts)分离 | 同能力实例可互换。变更调度算法保留会话锁、容量预留与过期写入测试。先测探测延迟和全局预留锁等待，再评估扩容方案 |
| 模型与网关 | 同协议模型可配置，网关可作为候选端点 | 中等。端点参与版本绑定。已有会话保留原路由。双网关实验预算 10、实际用量 24，不能承诺硬上限 |
| Harness | [入口](../apps/agent-server/src/harness/registry.ts)统一了事件流，离线 Fake 与真实 Claude 各有路径 | 较高。真实目标仍统一调用 Claude，[适配器](../apps/agent-server/src/harness/claude/claude.ts)同时组装工作目录、工具、审批和 SDK。第二种真实实现先通过取消、检查点、文件发布与上下文恢复测试 |
| Sandbox | [Guest](../apps/agent-server/src/sandbox/session.ts)覆盖命令和文件操作，清理已能脱离原模型 | 较高。终端、预览、服务和生命周期仍直接依赖 E2B。先按操作验证能否只读探测、显式唤醒及确认停止，再决定接口 |
| 数据与工作区 | PostgreSQL 决定可见版本，文件卷保留内容，SDK 卷保留原生记录 | 数据库替换成本高，当前接受这一取舍。优先验证同批备份恢复及缺卷降级。AgenticFS 直写另行验收 |

#### 下一轮验收顺序

1. **P0，部署与恢复。** 在隔离环境完成一轮包含文件和工具调用的任务，退出 A，在 B 续聊。分别保留和移除原生记录，再注入执行中断和旧节点迟到写入。对照模型实际输入、数据库事件、文件版本与浏览器提示。已派发且结果未知的操作不得自动重放。依据见 [T06–T10](../enterprise-agent-infra-requirements.md#91-p0-端到端验收)、[备份要求](../docs/development.md#数据与备份)。
2. **P0，云端开放前。** 用两个不同归属的节点复核 [ADR-018](ADR.md#adr-018)，确认错误节点无执行或清理请求、原归属恢复后复用实例。若启用 [AgenticFS](../docs/sandbox.md#agenticfs-持久目录)，分别验证沙箱释放后的数据保留及访问边界。当前共享接入点限同一信任域，跨租户开放前须隔离角色、接入点和执行池。
3. **P1，区分进程重启与实例释放。** [预览](../apps/agent-server/src/sandbox/e2b.ts)和[服务列表、日志](../apps/agent-server/src/sandbox/services.ts)依赖进程内连接缓存。全部相关进程重启后，即使沙箱运行中也可能不可用。验证缓存丢失、实例休眠、归属不符三种情况。只读探测不得隐式唤醒或延长计费，界面应提供与原因一致的恢复操作。
4. **按业务触发。** 首个真实任务按 [ADR-017](ADR.md#adr-017)记录输入版本、交付证据和人工验收。Qoder 继续独立验证。尚无证据需要引入外部队列、工作流引擎或独立调度服务。

**恢复的边界**　[原生记录缺失](../apps/agent-server/src/harness/claude/context.ts)时，当前实现最多选取首轮和最近 15 轮，单轮成功答复从数据库取前 1500 字符，补充历史受 48 KiB 限制。浏览器可查的完整记录可能超过模型收到的上下文。验收要检查缺失提示和具体保留内容，不能仅凭下一轮返回成功判定恢复完整。

<a id="arch-009"></a>
## ARCH-009

### 2026-12-28 复核从提交到恢复的职责边界

基线 `5ee4e57`。自 [ARCH-008](#arch-008) 的 `f216a97` 以来只合入了架构文档。本轮从控制面、执行端和用户看到的结果交叉验证，发现两个可复现的 P1 问题。建议保持三个应用与 PostgreSQL 的部署边界，先完成 [ADR-019](ADR.md#adr-019) 的故障验收。

| 边界 | 现有保证 | 本轮判断 |
| --- | --- | --- |
| Web、HTTP 事件 → 控制面 | 共用准入事务，公开事件可按序号回放 | 排队和执行共用 RUNNING。查看进度时应结合派发状态，分别观测排队耗时与实际执行耗时 |
| 调度 → 执行 | 调度策略选择候选，数据库在锁内授权，已派发任务失联后不自动重发 | [LP-023](ISSUES.md#lp-023) 已复现。控制面四个本地槽位均忙时，排队过期没有独立处理路径。增加 Agent 容量无法解决这一点 |
| 执行 → 工作区 → 用户 | 工作区用不可变版本发布，成功提交前复核写入资格。原生记录丢失时支持有限文本恢复 | [LP-024](ISSUES.md#lp-024) 已复现。整个快照缺失时准备阶段就失败，用户却收到模型错误。应保留阻止执行的行为，并明确告知恢复范围 |
| 云沙箱与存储 | 执行和管理分别核对归属，未知写入保留隔离 | SDK 原生记录、已确认工作文件、云端实例和进程内连接分别验收。真实双账号、跨主机卷和缓存丢失后的恢复仍待实测 |
| Harness、工具与网关 | 内置工具资格已共用规则，运行端独立授权。模型请求可经候选网关验证 | [ADR-020](ADR.md#adr-020) 仍缺第二套真实适配器的对照证据。按 [ADR-021](ADR.md#adr-021) 保留直连，不能用共享预算实验承诺硬限额 |

**建议次序**　先让数据库协调循环在执行槽满时也能结束逾期排队，保留派发时的最后校验。随后补齐工作区准备失败的协议、持久化与展示。再用同一会话贯穿备份恢复、节点切换和浏览器重连，核对模型输入、版本指针、文件内容与用户提示。暂不增加队列组件或改变 Task 启动条件。

**验证范围**　使用隔离 PostgreSQL、真实调度循环和本地 HTTP 替身验证槽位占满。排队年龄通过测试库回拨开始时间模拟。使用真实 Agent Server 和本地计数端点验证快照缺失。网页提示通过源码核对，未做本轮浏览器、真实模型、云端或跨主机验收。复现步骤见上述问题条目。

## 如何更新本页

1. 评审时注明代码基线、观察到的耦合和影响范围。涉及取舍、迁移或跨模块契约的变化，在 [ADR.md](ADR.md) 记录理由。
2. 实施时一次验证一个边界。修改调度、租约、取消或恢复前先读可靠性红线，关注提交、检查点和完成路径的锁顺序。
3. 验收后更新基线和相关行，附实现提交、测试证据及未验证范围。涉及模型上下文时比对实际模型输入、持久化记录与用户界面。Fake 测试和真实 SDK 验证分开记录。
4. 已完成的行为同步到 [模块文档](../docs/README.md)。决策被替代时保留旧记录及后继编号，方便追溯。

## Codex 每日架构评审

<!-- codex-review:2026-12-29 8acdf3ede46b0f06b84b54ffebb99adf29d100d5 -->
### 2026-12-29 · `8acdf3ede46b` · Codex 会话内复核

- **结论** 从 `d5dd2d3c1a77` 到当前版本，重点复核 Task V2 的调度与验收边界。保留停用账号不能自动验收的约束，补齐跳过验收的审计记录。无需调整服务拆分。
- **证据** [tickTask](https://github.com/xushun007/navi-plane/blob/8acdf3ede46b/apps/control-plane/src/infrastructure/postgres/tasks.ts#L270-L276) 对已完成且处于 CHECKING 的任务，在账号被停用时只清空 check_run。按同文件第 56–62 行的状态投影，未决的成功执行会变成 REVIEW。普通定时派发分支则显式记录 OWNER_DISABLED。[现有回归](https://github.com/xushun007/navi-plane/blob/8acdf3ede46b/tests/integration/tasks.test.ts#L200-L205) 覆盖派发前停用。
- **P2 风险** 执行成功后、自动核验前停用账号，恢复后可能无法判断为什么仍需人工验收。未发现越权交付。此项基于静态复核，尚未复现该时序。
- **行动** 用隔离 PostgreSQL 创建匹配自动验收条件的任务，完成 Run 后以禁用身份调用 tickTask，再恢复账号。断言不交付、不启动新阶段，并能查询到跳过原因。建议以该轮为单位记录原因和时间，避免将未核验误记成校验失败。

- **后续验证** 隔离 PostgreSQL 中复现了上述 P2。014 迁移和调度事务为该轮保存跳过时间并递增任务版本。回归覆盖最终交付、阶段推进、旧版本拒绝及人工验收后的记录保留。

[工作流](../.github/workflows/architecture.yml) 按北京时间每天 08:00 调度，实际启动可能延迟。只读 Codex 依据[评审要求](../.github/architecture-prompt.md)查阅代码、历史决策和上次风险。按北京时间每天保留一份成功评审。已记录当天评审时重跑跳过模型调用。运行需要仓库 Actions Secret `OPENAI_API_KEY`，使用 OpenAI API 计费。没有密钥或调用失败时工作流报错，下方检查结果不能作为 Codex 已评审的依据。

## 每日架构评估

<!-- review:2026-12-29 6b7e06cb776925e6544040e9b84a444d5dc5c843 -->
### 2026-12-29 · [运行记录](https://github.com/xushun007/navi-plane/actions/runs/52462248974)

- 对比 `d5dd2d3c1a77` 至 `6b7e06cb7769`，应用、协议、脚本和测试共变动 92 个文件。
- 依赖安装 通过，模块依赖和 Harness 边界 通过，类型与 Web 构建 通过，迁移、租户隔离、任务分组和交接 通过。
- 规则检查提示。核对迁移兼容性与租约失效后的拒写。验证新旧节点的协议兼容性。用隔离账号复查挂载归属和重连。回归刷新、断线和误重放。
<!-- /review -->

<!-- review:2026-12-28 d5dd2d3c1a77f2168ccc6088aac2564d37ea63c2 -->
### 2026-12-28 · [运行记录](https://github.com/xushun007/navi-plane/actions/runs/52326572187)

- 对比 `3bda2362433f` 至 `d5dd2d3c1a77`，应用、协议、脚本和测试共变动 141 个文件。
- 依赖安装 通过，模块依赖和 Harness 边界 通过，类型与 Web 构建 通过，迁移、租户隔离、任务分组和交接 通过。
- 评估与建议。核对迁移兼容性与租约失效后的拒写。验证新旧节点的协议兼容性。用隔离账号复查挂载归属和重连。回归刷新、断线和误重放。
<!-- /review -->

[定时工作流](../.github/workflows/architecture.yml) 每天北京时间 08:00 触发，也可从 Actions 手动运行。本节仅记录自动检查和按路径生成的规则提示，按北京时间保留每日最新一次检查。首次对比最近 24 小时，此后从上次评估的提交起算。评估依据为[规则](../scripts/architecture-review.py)、架构边界测试、构建和隔离 PostgreSQL 回归。检查失败或未执行会明确记录。云账号、真实模型、跨主机与 Compose 均不在自动验收范围内。
