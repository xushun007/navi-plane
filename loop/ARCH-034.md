# ARCH-034 · NaviPlane 能支持怎样的生产负载

2026-12-30 · 本地 main `06aa96c` · [上轮验收](ARCHITECTURE.md#arch-033) · [路线图](ROADMAP.md) · [可靠性红线](LESSIONS.md)

**建议继续在受信任的小团队试用。多控制面扩容前，先证明任意一个可接单副本都能读到同一份文件、执行同一套策略。** 如果要向互不信任的账号开放，还要验证现有交互连接的撤权和真实云资源隔离。这几项直接决定谁能执行、读到什么、消耗谁的额度。

本轮检查代码、文档和历史验收，在隔离 PostgreSQL 17 复现了四类问题。没有修改运行逻辑、调用付费模型、创建云资源或重跑 Compose。下文的 P0 指相应开放条件下必须解决的问题，无意要求单机用户部署新服务。

## 1. 当前架构的可靠性边界

~~~text
用户或自动化事件
  ├─ Session 保存对话与工作区引用
  └─ Task 保存目标、版本、阶段、验收和决策
           ↓ 触发一次尝试
       Run 写入 PostgreSQL → 领取租约 → 预检 → 权限与配额复核 → 派发
           ↑                                               ↓
       事件流、终态与版本指针 ← 受租约保护的提交 ← Agent Server / Harness
           │                                               │
       控制面文件卷                                  SDK 快照、沙箱、外部工具
~~~

| 问题 | 当前保证 | 仍需独立证明 |
| --- | --- | --- |
| 同一请求会执行两次吗 | [提交](../apps/control-plane/src/infrastructure/postgres/submission.ts)有幂等语义，[派发](../apps/control-plane/src/infrastructure/postgres/leases.ts)区分未授权与已授权，过期写入受 fence 限制 | 外部操作实际生效后丢失回执，数据库无法推断结果。保持中断待核对 |
| 切换节点能恢复吗 | [工作区](../docs/workspace.md)支持工作树、检查点和 SDK 历史的不同恢复路径 | 模型上下文、控制面附件、SDK 文件和云卷分别验证。进程、内存和未完成的命令继续暂缓 |
| Run 成功能代表 Task 完成吗 | [状态计算](../apps/control-plane/src/infrastructure/postgres/tasks.ts#L52-L65)区分执行、评审、交付。固定文件支持名称与摘要自动核对 | 命令退出码只对应当次执行，不能证明最终提交已通过 CI |
| 能否替换执行器 | 已有协议、能力发现、Claude、Codex 和外部 Agent 接入，浏览器使用公共协议 | 同一接口不能保证各执行器都支持续接、审批、用量或取消回执。按能力验收，缺失时明确拒绝或降级 |

**保留** PostgreSQL 单一状态源、Session 单写、Task 与 Run 分离、执行器适配、独立运维看板。当前证据指向文件可见性、锁内计算和事件格式。换消息队列无法单独解决这些问题。

## 2. 按风险排序的发现

### P0-A · 多副本能领取同一队列，却未必能读取同一附件

**已复现，触发条件是控制面文件根目录不共享。** 在空库中用控制面存储模块 A 提交含 5 字节文本的 Run，并用 A 完成一次独立的配额预留。另一个进程 B 连接同一数据库，使用不同的空目录。B 能领取附件 Run，调用 `loadInput` 时得到 `ENOENT`。等未派发租约到期后，改回 A 的文件根目录，重新领取并成功装载。实验只执行到输入读取，没有调用模型。

[队列](../apps/control-plane/src/infrastructure/postgres/queue.ts#L15-L40)根据数据库状态领取。[附件元数据](../apps/control-plane/src/infrastructure/postgres/artifact-queries.ts#L30-L39)在库内，[内容](../apps/control-plane/src/infrastructure/files/artifacts.ts#L60-L63)依赖控制面文件目录。[执行路径](../apps/control-plane/src/modules/runs/execute.ts#L73-L102)在 Agent 预检前加载输入，通用异常路径会尝试标为中断。换一个健康的 Agent Server 无法修复控制面的缺文件。

- **现在可做**　控制面统一挂载同一产物卷。不要只核对目录名或 Agent 的 SDK 卷。
- **最小改动**　在现有 ArtifactStorage 上做跨副本读写校验。由一个副本写随机对象，其他副本打开并验证摘要。新副本校验前不领取相关工作，运行中失去存储时给出独立错误原因。
- **验收**　共享库、不同卷、相同路径也必须识别错误。共享卷时 A 上传、B 执行、A 下载的摘要一致。缺卷时保持未派发，不产生模型费用。无需先接入对象存储。

### P0-B · 不同控制面可以对同一账号作出相反的准入决定

**配额差异已复现。** 同库同租户同用户，A 设置日上限 10、单次预留 10，成功占用全部额度。B 保持默认关闭，第二次派发依然成功，预留列为空。换回相同策略后，下一次派发被拒绝。使用真实存储事务和合成节点，没有发出模型请求。相同配置下的[并发竞争测试](../tests/integration/token-quota.test.ts)仍然成立。

[限制](../apps/control-plane/src/infrastructure/postgres/limits.ts)由各进程加载，[配额判断](../apps/control-plane/src/infrastructure/postgres/token-quota.ts)可按本地配置关闭。[账号文件](../docs/identity.md#账号停用与凭据轮换)也需要各副本同步。单个进程会拒绝无效文件，但无法发现另一台机器仍在使用旧的有效文件。后者为代码推断，未做跨主机撤权实验。

- **最小改动**　明确一个集群策略版本，覆盖身份模式、授权版本、并发与额度参数。用数据库记录期望版本，副本就绪时检查，变更后旧版本停止受理和派发。权限检查使用实际加载的版本，不能只比较文件路径。日志仅记录版本和原因，禁止记录密码或密钥。
- **验收**　用两个进程复现滚动升级、旧文件、漏配额度和配置损坏。旧副本不能继续放行，新策略不得重复扣额。已有授权按明确规则收尾。保留单机静态配置。

### P0-C · 对外开放前要明确停用账号后还能做什么

**代码确认，当前行为已在文档中声明。** 新 HTTP 请求和待派发 Run 会复核账号。已建立的 [WebSocket 终端](../apps/control-plane/src/http/terminal.ts#L74-L106)持续转发输入，心跳复核的是终端租约。[SSE](../apps/control-plane/src/http/events.ts#L81-L104)通过建立连接时的身份继续读事件。停用账号后，这两类连接没有共同的撤权期限。已派发执行允许完成有合理性，终端后续键入的命令则代表新的操作。

- **最小改动**　先定义撤权语义。建议终端在转发新输入前检查授权版本，心跳复核并关闭失效连接。订阅在下一次补读或心跳停止。身份源不可用时停止接受新交互，保持现有沙箱写入者核对。不要把强制关闭连接当作远端进程已终止。
- **验收**　保持终端和 SSE 在线，禁用用户并观察最后一次可写、可读时间。覆盖另一个正常用户、身份源异常、重连和终端关闭回执丢失。另用两个真实云账号和主机完成[异凭据拒绝与原账号恢复](../docs/workspace.md#双主机检查点sdk-历史与异凭据拒绝)。

### P1-A · 每次派发重算当日用量，其他租户也要等待

[事务](../apps/control-plane/src/infrastructure/postgres/leases.ts#L30-L114)先取得 [4311007 全局锁](../apps/control-plane/src/infrastructure/postgres/runtime-admission.ts#L6-L9)，锁内检查身份、容量及额度。[视图](../apps/control-plane/src/infrastructure/postgres/migrations/023.sql)逐条读取用量和流式进度再聚合。即使两个账号使用不同节点，派发仍共享此锁。文件身份源还会在该路径同步读文件，故应继续限制为本地小文件。

| 同租户当日已结算 Run | 100 | 1,000 | 10,000 |
| --- | ---: | ---: | ---: |
| 双上限查询耗时中位数，5 次，毫秒 | 1.4 | 11.9 | 101.9 |

独立简单求和的另一组 10,000 条样本为 55–60 毫秒。两组查询和数据分布不同，不能把数字换算成生产吞吐量。此前 24 个请求的离线压测关闭了额度，无法证明启用后的表现。

**建议**　先增加锁等待、锁持有时间和额度查询耗时，补一个历史用量较大的租户与一个空租户同时提交的对照。若延迟随历史增长，保留 Run 明细作核对依据，在同一事务按日、租户、用户维护预留与结算计数，固定加锁顺序。覆盖未知用量、迟到终态、重复结算和 UTC 跨日，再考虑拆锁。

### P1-B · 工具记录越长，断线补读成本增长越快

[执行器事件汇总](../apps/control-plane/src/modules/runs/execute.ts#L208-L222)每次传递全部步骤，[存储](../apps/control-plane/src/infrastructure/postgres/progress.ts#L33-L44)替换整列，[事件触发器](../apps/control-plane/src/infrastructure/postgres/migrations/001.sql#L170-L188)把完整数组再次写入事件。按固定大小每次新增一步，累计条目数为 n(n+1)/2。

| 步骤 | 累计事件 JSON | 说明 |
| --- | ---: | --- |
| 100 | 5,795,850 字节 | 每步约 1 KiB 输出，只发一次成功事件 |
| 200 | 23,061,700 字节 | 最后一条事件仅 229,435 字节 |
| 第 137–200 步 | 12,371,488 字节 | [一页 64 条](../apps/control-plane/src/infrastructure/postgres/events.ts#L19-L31)，尚未计 SSE 封装 |

**建议**　先改为按步骤 ID 发送增量，保留终态快照。重连支持从最近快照加游标恢复，分页同时限制条数和字节。定义旧游标回退后再清理历史。验收要比较实时、断线补读和刷新三条路径的顺序、输出、审批与文件变化，覆盖重复事件和旧格式。独立观察数据库行重写成本，单改传输协议不会消除全部写入开销。

## 3. 主流 Cloud Agent 对照

下表核对官方公开能力，不推断厂商内部锁、队列或存储实现。未做跨产品性能、价格或安全排名。前四项比较云端执行，后两项比较任务与治理设计。

| 对照对象 | 官方明确的行为 | NaviPlane 的取舍 |
| --- | --- | --- |
| [OpenAI Codex Cloud environments](https://learn.chatgpt.com/docs/environments/cloud-environments) | 限定网络目的地，可将 HTTP 凭据设置为占位符，由代理对获准 HTTPS 目的地替换 | [沙箱](../apps/agent-server/src/sandbox/e2b.ts#L157-L188)已有默认限制与域名放行。[准备脚本](../docs/environment.md)与执行共享网络策略。若接入私有依赖，先拆分准备和执行所需权限，密钥只给对应服务 |
| [Claude Code on the web](https://code.claude.com/docs/en/claude-code-on-the-web) | 托管环境用 GitHub 代理，GitHub 凭据不进入虚拟机。支持把云端会话带回终端，明确交接方向 | 复用已有工作区版本与恢复证据。把文件、SDK 记录和外部操作各自恢复到哪一步汇总给用户。维持[受信本地发布](../docs/git-delivery.md)，接入私有仓库时再引入限定仓库和操作的凭据代理 |
| [GitHub Copilot 云端任务](https://docs.github.com/en/copilot/concepts/copilot-surfaces/copilot-on-github) | 通过会话日志、分支与 PR 协作审查。Actions 与云沙箱的仓库范围不同 | [交付验证](../docs/verification.md)识别命令和退出码，但执行后仍可改文件。优先把验证记录绑定输入提交、最终差异摘要与产物，后续变更标为需复验。由 navi-sdlc 对接 PR 和 CI |
| [Cursor Cloud Agents 原文地址](https://cursor.com/docs/cloud-agent.md) 本轮重定向至 [Grok Build Cloud Agents](https://docs.grok.com/build/agents-window/cloud-agent.md) | 当前页面说明独立 VM、并行 Agent、运行环境快照及产物。以重定向后的文档为准 | 已有独立 Session、工作目录与检查点。先做同一基线、两个真实沙箱修改同名文件、取消其中一个的隔离测试。无需先增加并行编排层 |
| [Multica 核心概念](https://multica.ai/docs/zh/concepts) | 智能体是可复用配置，一个任务可有多次运行，运行结束与任务完成分开 | 对象边界已一致。保持 Run 作为尝试，Task 持有目标和验收。外部 CR Agent 以后复用委派契约，简单确定性检查保留为工具 |
| [Paperclip 预算与审计](https://docs.paperclip.ing/guides/day-to-day/costs/) | 显示预算利用率、超额暂停、恢复操作和不同口径的成本 | [每日配额](../docs/development.md#每日-token-配额)已有预留与结算。先区分已结算、在途、待核对，显示恢复时间与责任范围。暂停节点只影响新派发，避免将其标为紧急停止 |

## 4. 模块化与交互评审

| 边界 | 代码观察 | 下一项值得做的工作 |
| --- | --- | --- |
| Identity → 调度 | 生产 [worker](../apps/control-plane/src/modules/scheduling/worker.ts) 传入检查函数，但底层 [dispatch](../apps/control-plane/src/infrastructure/postgres/leases.ts#L14-L19) 参数可选。当前生产路径传了检查 | 让对外可调用的派发入口必需授权依赖，直接测试显式提供测试策略。组织、目录同步和 SSO 留给 navi-enterprise |
| 控制面 → 存储 | 附件已经有接口。工作区服务、控制面产物、SDK 快照依赖不同存储 | 为每类存储定义可读、可写、归属不符、内容损坏的检查及可见状态。先补契约测试，再决定是否更换后端 |
| Agent Server → Harness | [执行入口](../apps/agent-server/src/index.ts#L273-L318)按 Runtime ID、能力与活跃 Run 校验。活跃表在流关闭时移除，不承担跨进程持久去重 | 维持已授权请求不自动重放。接入会产生外部写入的工具前，要求可关联请求 ID、操作结果及未知状态的查询路径 |
| Task → UI | [TaskBoard](../apps/web/src/features/tasks/TaskBoard.tsx)约千行，[任务存储](../apps/control-plane/src/infrastructure/postgres/tasks.ts)同时处理查询、动作和定时推进 | 先固定状态迁移测试。下次修改时按任务详情、验收、恢复拆视图，按查询与状态变更拆文件，保留同一事务边界 |
| 运维 → 使用者 | 运行失败文本已覆盖撤权与额度不足，终端、任务、会话的恢复原因分散 | 会话只给出“发生了什么、保留了什么、现在能做什么”。独立看板展示副本策略版本偏差、附件可读性、锁等待和未确认消耗。此轮仅审代码，未做视觉或用户可用性测试 |

## 5. 建议的实施顺序和退出条件

1. **先让副本可以安全替换。** 新增两项启动和运行期检查，覆盖产物读写与策略版本。复用同一套双进程测试，强制在 A 提交、B 领取，再互换。看板能解释某副本被排除的原因。遇到缺文件不能创建空白会话或重放已派发请求。
2. **在扩大用户范围前完成撤权和隔离。** 测试在线终端、SSE、待派发请求和已有执行四种状态。独立云账号和物理主机要有部署证明，两把 API Key 不足以证明账号不同。
3. **按真实负载治理两条增长曲线。** 先观察当日用量增长对其他账号的排队 P95 的影响，再优化配额。工具事件按 100、200、400 步回放，比较字节、峰值内存和渲染一致性。目标是步数翻倍时事件总量接近两倍，并明确长时间离线后的恢复路径。
4. **随后再接研发交付。** 通用基座只需交付可核验的输入、变更、验证记录和输出。暂缓企业组织模型、自动发布、通用多 Agent 编排、进程级恢复和新增常驻中间件。

## 附录 · 复测口径

仅用独立测试库。以下为本轮复现实验的条件和观测点，方便在修复后用同一口径复查。

- **跨副本**　应用 001–023 迁移。两个 Node 进程分别导入 [storage.ts](../apps/control-plane/src/storage.ts)，共用 DATABASE_URL，用不同 NAVI_ARTIFACT_DIR。A 执行 submit，上传 review.txt，内容为 hello。B 调用 claim 与 loadInput。保持未派发，租约到期后换回原目录做阳性对照。额度实验使用同一所有者的不同 Session、容量为 4 的合成节点和显式通过的身份检查。额度实验不读取附件，两个进程另行设置额度变量，查询 runs 的 dispatched、token_reservation 和 failure。
- **事件**　创建一个合成 Run，循环 200 次，每次把一个新 UUID 的成功 Bash 步骤追加到 steps 并令 sequence 加一，标准输出为 1024 个随机十六进制字符。按序号对 run_events 的 `octet_length(payload::text)` 求和，不计创建事件。数字表示逻辑 JSON 字节，不能代替压缩后磁盘占用、WAL 或实际网络流量。
- **配额**　独立库中生成一个租户同一账号的 10,000 条已成功派发记录，预留 1000，输入、输出、缓存读取、写入分别为 300、200、30、20。将当日记录数调为 100、1000、10000，其他记录归前一天，每组执行 ANALYZE。每次先获取事务锁 4311007，再测 [双上限聚合](../apps/control-plane/src/infrastructure/postgres/token-quota.ts#L10-L18)的本机往返耗时，不计获取锁的等待。原始毫秒序列分别为 5.4/1.3/1.0/2.6/1.4、11.9/8.4/11.7/12.5/12.4、100.5/116.4/94.8/106.2/101.9。样本未模拟真实长上下文、租户分布、并发争用和生产硬件。
