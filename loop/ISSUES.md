# Issues Loop

评估发现的问题清单。修复 Agent 按此文件循环工作，状态以 `loop/ISSUES.md` 为唯一记录。

## 历史增量评审（2026-12-25）

- 范围：`f5fe3f9 → 8d59ee9`，重点复核 LP-004、LP-016、LP-017 修复、多文件项目版本、实时执行状态与 Workspace 维护。
- 结论：18 项中 13 项 FIXED、5 项 OPEN；未确认新增 P0。LP-004、LP-016 和 LP-017 的 succeed 目标路径修复有效；检查点发布仍有同类 P1 死锁，单列 LP-018，不撤销 LP-017 原路径的修复结论。
- 检查：Lint、类型检查、20 文件 / 102 项单测、5 文件 / 19 项隔离 PostgreSQL 测试及 Web 构建通过；构建仍有既有警告。1024 个连续片段的落库由 1024 次降至 33 次，本轮本地对照约 958ms → 29ms，未测 WAL 字节。
- 证据：独立测试库中将 Session 锁与检查点更新的同构 CTE SQL 强制交错，复现 `40P01`；这是数据库锁序验证，不是实际 SDK 端到端验收。测试库已清理。
- 边界：未执行浏览器、Docker、跨主机部署或真实 provider 验收。评审期间及随后新增的项目提案/审核改动不在本轮范围；同步时 HEAD 为 `29f7d6e`，仅确认 updateSteps 检查点路径仍保留反向锁序，不代表后续增量已整体通过评审。
- 待办：优先处理 LP-018；LP-008、LP-013、LP-014、LP-015 保持 OPEN。历史验证保留原始证据，不视为本轮全部复跑。

## 历史整体评审（2026-12-24）

- 基线：`f5fe3f9`。覆盖 Control Plane、Agent Server、Web、共享协议、Workspace、工具、SQL、部署配置及测试。
- 结论：17 项中 10 项 FIXED、7 项 OPEN；本轮未确认新增 P0。优先处理 LP-017 成功发布死锁、LP-016 满载排队截止，以及 LP-004 写放大。
- 检查：主流程 Lint、类型检查、20 文件 / 93 项单测、Web 构建通过；构建有大 chunk 和 `use client` 警告。评审子代理在全新隔离 PostgreSQL 中执行 13 文件 / 21 项数据库及 SDK fixture 回归通过，并以同构 SQL 交错复现 LP-017 的 `40P01`。
- 边界：本轮未执行 Playwright、Docker、跨主机部署或付费 provider 验收；本地 Messages fixture 不等于真实 provider 验收。历史「验证」保留原始证据，不视为本轮复跑。
- 校正：LP-011、LP-012 同步为 FIXED；LP-004 仅剩数据库写放大；LP-015 已有真实模型手工记录，缺的是显式开关的可重复自动化入口。撤销此前 Langfuse metadata 整体覆盖的误报。

## 工作流（修复 Agent 必须遵守）

1. 选取一条 `状态: OPEN` 的 issue，优先 P0，将其改为 `IN_PROGRESS`。
2. 修复范围收敛在该 issue 的验收标准内，不混入无关改动。
3. 运行相关 lint / typecheck / test 通过后，改为 `FIXED`，并在「验证」行填写 commit 与测试证据。
4. 无法修复或决定不修：改为 `WONTFIX` 并在「验证」行写明原因。
5. 只允许修改「状态」「验证」两行；问题描述与验收标准由评估方维护。
6. 每个 issue 一次独立 commit，message 用英文，如 `fix(lp-006): bound actual zip output size`。

状态取值：`OPEN` / `IN_PROGRESS` / `FIXED` / `WONTFIX`

---

## P0 — Multi-user production access

<a id="lp-038"></a>
### LP-038 Revoke active terminal and event streams when an account is disabled
- 状态: FIXED
- 位置: [Terminal](../apps/control-plane/src/http/terminal.ts), [SSE](../apps/control-plane/src/http/events.ts), [Identity](../apps/control-plane/src/identity/provider.ts)
- 问题: Disabling a file-backed account denies new requests. Existing terminal and Task event connections continue to use the original identity.
- 验收: Reject further terminal input and new event delivery when the account is disabled or its identity source becomes unavailable. Close idle streams within a documented bound, stop renewing terminal leases and preserve the writer fence until shutdown is confirmed. Test Task and Run SSE, active and idle terminals, unaffected users and reactivation requiring a fresh connection. Disconnecting SSE must not cancel a Run.
- 验证: 175316a, 11 focused tests passed with PostgreSQL 17 and a simulated terminal agent. Prior reproduction at [ARCH-045](ARCH-045.md), 94eb012. New requests returned 401. The old terminal renewed and forwarded input after 22 seconds. An existing Task stream delivered an event committed after disablement.

## P0 — Sandbox ownership

<a id="lp-022"></a>
### LP-022 Verify provider scope before reusing an existing sandbox
- 状态: FIXED
- 位置: [Run dispatch](../apps/control-plane/src/modules/runs/execute.ts), [E2B lookup](../apps/agent-server/src/sandbox/e2b.ts), [ADR-018](ADR.md#adr-018)
- 问题: Nodes with the same Agent ref can have different cloud credentials. A lookup under another account could report a live instance as missing, leading to a replacement or an orphaned resource.
- 验收: Use two nodes with identical refs and distinct scopes. Bind on A, then make only B available. Run, terminal, preview and service access must reject the mismatch without releasing, replacing or overwriting the binding. Restore A and verify reuse. Cover key rotation, legacy bindings, stale responses, cross-tenant denial and cleanup after the original model goes offline.
- 验证: With PostgreSQL and two local HTTP nodes, B received /execute for A’s sandbox before the fix. After the fix B receives no dispatch and A reuses the saved ID on return. Sandbox and terminal integration tests cover rejected writes, legacy records, cleanup, preview and service routing. Real cloud accounts remain untested.

## P0 — M3 可靠性前提

### LP-001 Run 执行无持久化队列
- 状态: FIXED
- 位置: `apps/control-plane/src/index.ts`（`void execute(...)`）、`execute.ts`
- 问题: 执行是控制面进程内 fire-and-forget，进程崩溃则 Run 悬挂，重启前无法恢复或重新领取。
- 验收: Run 以 PostgreSQL 为队列，`FOR UPDATE SKIP LOCKED` 领取；控制面重启后未完成任务可被协调处理（对应 T09）。
- 验证: c779d8f，lint、typecheck、构建、14 项测试和 5 项浏览器测试通过。隔离库强杀控制面后重启，4 条已派发任务中断，1 条排队任务成功，5 条记录 fence 均为 1。

### LP-002 启动全量扫 RUNNING→FAILED
- 状态: FIXED
- 位置: `apps/control-plane/src/store.ts`（启动 UPDATE）
- 问题: 启动时将所有 RUNNING 标为 FAILED，仅单实例安全；多实例会误杀他人在途 Run。
- 验收: 删除全量扫描，改为基于租约过期的协调；多控制面实例下不误判（依赖 LP-003）。
- 验证: 8f0c754，lint、typecheck、13 项测试通过，含双控制面启动与并发过期协调。

### LP-003 无租约 / fencing / INTERRUPTED 语义
- 状态: FIXED
- 位置: `runs` 表、`store.ts`、`execute.ts`
- 问题: 无执行租约与 fencing token，旧实例回传无法拒绝；强杀 Runtime 后 Run 直接 FAILED，无 INTERRUPTED/重试决策（T07、T08 未满足）。附带消除取消竞态：cancel 早于 `running.set(id)` 时 abort 落空，SDK 白跑一轮。
- 验收: 租约列 + fencing token 校验写入；失联 Run 进入 INTERRUPTED 并按副作用可确认性决定重试或终态；过期 token 写入被拒绝。
- 验证: d02af6d，lint、typecheck、12 项测试通过，含 PostgreSQL 过期写入与取消派发校验。

## P1 — 性能 / 正确性 / 演进基础

<a id="lp-025"></a>
### LP-025 Langfuse export fails behind an outbound proxy
- 状态: OPEN
- 位置: [Agent tracing](../apps/agent-server/src/observability/tracing.ts), [ARCH-023](ARCHITECTURE.md#arch-023)
- 问题: Behind the cloud environment proxy, both successful task runs had local trace IDs but no observations in Langfuse. Enabling the Node environment proxy restored link generation alone. The missing export does not block task delivery.
- 验收: Verify direct, HTTPS proxy and NO_PROXY routing for export and link lookup. Read back the expected run and session using the Langfuse v2 observations API with content capture off. On export failure, log a sanitized diagnostic without blocking delivery or replaying work. Do not log credentials, proxy URLs or prompt content.
- 验证: Open as of 87eab79. A standalone OTLP exporter with explicit httpAgentOptions.proxyEnv delivered one synthetic observation. The application path remains unverified after any fix.

<a id="lp-023"></a>
### LP-023 Queue expiry depends on a free control-plane execution slot
- 状态: FIXED
- 位置: [Worker](../apps/control-plane/src/modules/scheduling/worker.ts), [dispatch and reconciliation](../apps/control-plane/src/infrastructure/postgres/leases.ts)
- 问题: The worker cannot claim another Run while its four local slots are busy. Only dispatch checks the 180-second deadline. Reconciliation skips undispatched Runs. A queued Run can block its Session long past the deadline even when the Agent has capacity. LP-016 covers dispatch once called.
- 验收: Expire overdue undispatched Runs during reconciliation even when all workers are occupied. Preserve the final dispatch check. Test concurrent dispatch, cancellation, duplicate sweepers, one terminal event and Session reuse. Never interrupt dispatched Runs based on queue age.
- 验证: Reproduced on 5ee4e57 with one worker, isolated PostgreSQL and a local HTTP Agent advertising eight slots. Hold four response streams open. Submit a fifth Session and subtract 181000 ms from its Run start in the test database. After 2.6 s it was still RUNNING, undispatched and unclaimed. Closing one stream led to FAILED / unavailable. The Agent received only four execution requests. After the fix the same probe expired the fifth Run before any stream closed, with no claim or fifth dispatch. All 24 lease tests passed, including concurrent reconciliation, dispatch and Session reuse.

<a id="lp-024"></a>
### LP-024 Missing workspace snapshot is reported as a model failure
- 状态: FIXED
- 位置: [Workspace](../apps/agent-server/src/workspace/workspace.ts), [Agent event stream](../apps/agent-server/src/index.ts), [Web failure messages](../apps/web/src/features/runs/Execution.tsx)
- 问题: A missing referenced snapshot fails workspace preparation before inference. The fallback error handler sends model, directing users to check credentials or attachments instead of restoring the workspace.
- 验收: Distinguish workspace preparation failures across the Agent protocol, persistent Run, SSE and UI. Give safe recovery guidance without exposing paths. Preserve the existing version, reject unsafe or missing snapshots, and do not call the model. With an intact snapshot and only the native transcript missing, keep the bounded history fallback.
- 验证: Reproduced on 5ee4e57 using a fresh data directory, the real Agent Server and a local counting endpoint. Send /execute with the registered target, current runtime ID and a nonexistent workspace version. The stream returned reason=model with zero upstream requests. A separate preparation probe returned ENOENT. With an intact workspace and missing transcript, resolveContext selected postgres and recovered one supplied turn. Regression tests now verify persisted and replayed failure codes, no model calls on missing or unsafe snapshots, successful continuation after restoration and browser guidance after reload.

### LP-004 逐 delta 重写累计内容导致数据库写放大
- 状态: FIXED
- 位置: `apps/control-plane/src/execute.ts`（事件循环）、`store.ts`（append）、`008.sql`
- 问题: 正文和思考的每个 delta 均单独 UPDATE 并拼接累计全文；长回复的小增量持续重写大字段，放大数据库写入与 WAL 压力。SSE 已改为持久事件与 LISTEN/NOTIFY，不再是 80ms 全量广播。
- 验收: 按时间或大小批量合并同类 delta，终态前刷写；保持租约/fence 守卫、事件连续性和重放一致性。使用长输出对比写入次数与延迟，取消、失联不发布旧执行者内容。
- 验证: 2067b23，隔离 PG 1024 个 128 字节连续片段由 1024 次写入降至 33 次，单次本地对照约 569ms → 23ms。通过时间、大小、终态、重放及取消和失租测试。未测 WAL 字节。

### LP-005 事件模型无逐事件重放（FR-07）
- 状态: FIXED
- 位置: SSE 路由（`Last-Event-ID` 未读取）、协议 `run` 快照
- 问题: 快照合并无法表达独立事件；断线重连未从确认序号续传。
- 验收: append-only 事件表 + 序号；SSE 支持 Last-Event-ID 重放并与实时订阅衔接，不丢事件（T10）。
- 验证: d077eda，lint、typecheck、build 通过。12 项单测、9 项集成测试、6 项浏览器测试通过。订阅服务重启后从序号 1 连续恢复 2–77，Chrome 实测 Last-Event-ID 与前端去重，14 条历史快照逐条一致。

### LP-006 zip 解压防护可被伪造绕过
- 状态: FIXED
- 位置: `apps/agent-server/src/extract.ts`（fflate filter 用声明的 originalSize）
- 问题: zip 头 originalSize 可伪造，5MB 压缩包可造成解压内存放大。
- 验收: 按实际解压产出字节计数熔断（流式或等效），构造伪造头样本测试证明被拒绝。
- 验证: 9fc1a02，office.test.ts 新增 7 项回归，覆盖伪造大小、实际解压超限与目录冲突。

### LP-007 客户端幂等键未复用
- 状态: FIXED
- 位置: `apps/web/src/api.ts`（每次 send 新生成 UUID）
- 问题: 网络失败后重试带新 key，产生重复 Run，端到端幂等未闭环（T04）。
- 验收: 同一次用户发送的重试复用同一 Idempotency-Key；成功后再发送才生成新 key。
- 验证: 40443ff，12 项单测、9 项集成测试、9 项浏览器及 API 测试通过。6 个同键并发首发仅生成 1 个 Session、1 个 Run，模型模拟端仅收到 1 次请求。已覆盖响应丢失、手动重试、刷新及附件校验。

### LP-008 schema 迁移无版本追踪
- 状态: FIXED
- 位置: `apps/control-plane/src/store.ts`（启动迁移）、`001–017.sql`
- 问题: 启动时重放全部 SQL，虽有事务 advisory lock 防止同时执行，但无版本和校验记录；历史脚本重复执行，结构演进与部署排障依赖手工维护幂等性。
- 验收: 引入 drizzle-kit（或等效）带版本表的迁移机制，现有 schema 可基线化；覆盖空库、已有数据升级、重复启动及多实例启动。
- 验证: 2026-12-26，提交 `fix(postgres): version and verify schema migrations on startup`，见 ADR-012。隔离 PostgreSQL 的 schema-migrations.test.ts 六项通过，覆盖空库、并发、重复启动、保留已有数据和技能偏好、校验历史及失败回滚。合并前完整数据库集成测试 51 项通过，整合技能偏好迁移后定向回归 32 项通过。

### LP-009 日志无关联 ID 且丢弃错误详情
- 状态: FIXED
- 位置: 两个服务的 `console.error` 固定字符串
- 问题: 无 runId/sessionId 关联，错误对象被丢弃，无法排障（FR-12）。
- 验收: 启用结构化日志（Fastify pino），日志携带 runId/sessionId；记录脱敏后的错误详情，不含凭证。
- 验证: 2cfb27c，pool.test.ts 验证两服务日志 ID 关联、追踪跳转与凭据脱敏，logging.test.ts 验证异常字段白名单。

### LP-010 409 双语义未区分
- 状态: FIXED
- 位置: `apps/control-plane/src/index.ts` 提交路由、`apps/web/src/api.ts`
- 问题: 「会话忙」与「幂等键内容不一致」都返回裸 409，前端在幂等冲突时提示错误。
- 验收: 两种冲突返回可区分的错误码/消息，前端提示与真实原因一致。
- 验证: 79cac00，lint、typecheck、build 通过。Playwright 实测 SESSION_BUSY 和 KEY_CONFLICT 分别返回 HTTP 409，前端按响应码区分提示。

### LP-016 健康实例持续满载时排队截止失效
- 状态: FIXED
- 位置: `apps/control-plane/src/store.ts`（dispatch）、`leases.test.ts`（queue deadline）
- 问题: 无可用槽位时，180 秒截止仅在 nodes 为空的分支检查。健康实例一直满载则反复领取、让出租约，Run 长期保持 RUNNING，并阻塞同 Session 后续提交。
- 验收: 未派发 Run 的截止不依赖节点数量，持续满载和无健康节点均在截止后进入明确终态；已派发任务不套用排队截止。覆盖截止前恢复容量、取消与多控制面竞争。
- 验证: e7bd8c6，修复前满载及逾期才恢复容量两例均失败。修复后 13 项租约测试通过，覆盖无节点、持续满载、截止前恢复、取消、竞争和已派发任务。

### LP-017 普通 SDK 成功发布与并发提交锁顺序相反
- 状态: FIXED
- 位置: `apps/control-plane/src/store.ts`（submit、succeed；基线 314–364、386–411 行）
- 问题: 普通 Run 的 artifact 为空，succeed 跳过 Session 预锁，先更新 Run 再更新 Session；submit 先锁 Session，再插入受 one_active 唯一索引约束的 Run。并发时提交等待旧 Run 的成功事务，成功事务又等待 Session，形成死锁。事务回滚可导致提交 500，或已完成模型结果无法发布并被标为 INTERRUPTED。
- 验收: 所有成功发布统一采用 Session → Run 的锁顺序，不仅限于 artifact Run；保留最终 owned(lease) 守卫与产物/SDK 指针原子发布。在隔离 PG 强制交错成功发布和同 Session 提交，无 40P01，提交返回正常接受或 SESSION_BUSY；回归取消、过期租约、旧 fence、checkpoint 与 HTML 版本冲突。
- 验证: e593c81，隔离 PostgreSQL 中强制交错实际 succeed 和 submit，修复前阻塞在会话时已持有 Run 锁，修复后可锁 Run 且发布成功。30 项数据库和 SDK 集成测试通过，含过期租约、取消、检查点、HTML 版本冲突。2026-12-25 增量复核 succeed 目标路径通过；updateSteps 检查点路径的同类遗留问题另记 LP-018，不能据此认定所有发布路径均已安全。

### LP-018 检查点发布与并发提交锁顺序相反
- 状态: FIXED
- 位置: `apps/control-plane/src/store.ts`（updateSteps 的 checkpoint 分支、submit）、`leases.test.ts`
- 问题: 检查点 CTE 先更新 Run，再更新 Session；同会话提交先锁 Session，再插入受 one_active 唯一索引约束的 Run。交错时提交等待检查点更新的 Run 事务，检查点又等待 Session，形成死锁。可能导致提交失败或检查点与步骤回滚、Run 中断。这是 LP-017 的同类遗留路径，并非本轮增量新引入。
- 验收: 检查点发布统一采用 Session → Run 锁顺序，最终写入仍校验 owned(lease)，步骤与检查点保持原子发布。在隔离 PostgreSQL 强制交错实际 updateSteps(checkpoint) 与同 Session 提交，无 40P01，提交正常接受或返回 SESSION_BUSY；回归取消、过期租约、旧 fence、工作文件恢复及 succeed。
- 验证: 6e59440，隔离 PostgreSQL 强制交错 updateSteps、succeed 与 submit，修复前 Run 可锁行数 0，修复后 1。Lint、类型检查、121 项单测及全新隔离库 35 项集成测试通过。

### LP-019 终端停止结果未知却宣告关闭并解除排他保护
- 状态: FIXED
- 位置: `apps/agent-server/src/sandbox/terminal.ts`（close）、`apps/agent-server/src/sandbox/terminal-e2b.ts`（stop）、`apps/control-plane/src/http/terminal.ts`（closed 处理）、`apps/control-plane/src/infrastructure/postgres/sandbox.ts`（updateTerminal）
- 问题: PTY kill 失败时 finally 仅断开事件连接，不能证明远端进程已退出；terminalSession 捕获 stop 错误后仍发送 closed。控制面将 closed 解释为可释放 sandbox_op/sandbox_until，新 Run 或终端可立即准入，与仍存活的旧进程并发修改同一沙箱。这是上轮已发现、此次补登的 P1，不是实时预览引入。
- 验收: 明确区分确认退出与停止结果未知；未知时报告错误并关闭传输，但不得发送可释放准入的 closed。经状态核实或保守隔离后才开放新写入，不将断连或等待超时等同于进程退出。覆盖 kill 拒绝/超时且进程仍存活、wait 断连、后续 Run/terminal 被拒绝，以及正常退出先保存检查点再释放。
- 验证: 2026-12-26，1e9cab8、f03ce3b。PTY 替身验证 kill 失败、超时、信号送达但未退出、自然退出与检查点顺序。隔离 PostgreSQL 和 WebSocket 验证断连、过期写入、服务响应丢失、旧隔离记录重复迁移及销毁恢复。Chrome 验证未确认提示与二次确认销毁。未在真实云实例注入故障。

### LP-020 沙箱远端动作非 2xx 被误判为未执行并释放准入
- 状态: FIXED
- 位置: `apps/control-plane/src/modules/sandboxes/lifecycle.ts`（invoke、manageSandbox）、`apps/control-plane/src/infrastructure/postgres/sandbox.ts`（abandonSandbox）、`apps/agent-server/src/index.ts`（/sandbox）、`apps/agent-server/src/sandbox/e2b.ts`（manageE2B）
- 问题: invoke 将已发出请求的非 2xx 与无候选节点均返回 undefined；manageSandbox 随即 abandonSandbox，清除排他 reservation。Agent 在 pause/destroy 调用或后续状态确认失败时统一返回 503，不能证明动作没有副作用。新 Run/terminal 可立即准入，迟到的暂停或销毁会干扰新执行。这是上轮已发现、此次补登的 P1。
- 验收: 区分确定未派发、已确认完成和已派发但结果未知；仅确定未派发可立即释放。非 2xx、超时、响应丢失或动作后状态检查失败均保留必要保护，并核实远端状态后再准入，不自动重放未知动作。覆盖远端已接收动作却返回 503、迟到 pause/destroy、新 Run/terminal 拒绝，以及无节点时安全释放。
- 验证: 2026-12-26，423285e、f03ce3b。隔离 PostgreSQL 与本地 HTTP 节点验证无候选、503、错误状态、响应丢失、迟到休眠和销毁、拒绝新写入和只读核实。Chrome 验证未确认时保留销毁确认流程。未在真实云实例注入故障。

## P2 — 边界与工程收尾

<a id="lp-021"></a>
### LP-021 Live previews lose same-app redirects
- 状态: FIXED
- 位置: [Preview gateway](../apps/control-plane/src/http/preview-gateway.ts)
- 问题: The response allowlist stripped Location while forwarding the redirect status. Chrome stopped at the initial request.
- 验收: Resolve relative, root-relative and same-app HTTP targets within the current preview grant. Reject other grants, ports, external URLs and invalid destinations. Keep credentials isolated and WebSocket upgrades working.
- 验证: [Chrome](../tests/e2e/preview-redirect.spec.ts) follows a local redirect chain and displays the blocked response. [Gateway tests](../tests/unit/preview-gateway.test.ts) exercise isolated grants, header filtering and WebSocket traffic over the private stream. No live cloud account was used.

### LP-011 SSE 断开检测不可靠
- 状态: FIXED
- 位置: `apps/control-plane/src/events.ts`（registerEvents、replay）、`events.test.ts`
- 问题: 原实现依赖 out.destroyed 检测断开，客户端 abort 后继续写流可能触发未处理错误。
- 验收: 监听连接 close 事件退出循环并释放订阅；客户端异常断开无未处理错误，不取消 Run。
- 验证: 事件改造 `d077eda`；`f5fe3f9` 复核已监听 reply.raw close，abort 并 destroy 流，finally 释放监听。评审子代理隔离 PG 回归包含 events.test.ts 的 reader.cancel、服务重开和连续回放；断开后 Run 保持 RUNNING。

### LP-012 Agent Server 无并发 Run 上限
- 状态: FIXED
- 位置: `apps/agent-server/src/index.ts`（capacity、/execute）、`drain.ts`、`tests/integration/pool.test.ts`
- 问题: 原实现每 Run 一个 SDK 子进程，无上限，多会话可耗尽资源。
- 验收: 并发上限 + 超限明确拒绝；控制面可在持久队列等待可用槽位。
- 验证: `f5fe3f9` 复核 AGENT_CAPACITY 默认为 4、限制 1–64，/execute 在 runs.size 达上限时返回 429，接受请求后同步 track。评审子代理隔离回归包含双 Agent capacity=1 的分配和满载延后；本轮未单独直连 /execute 压测 429。满载截止问题另记 LP-016。

### LP-013 MODEL_PRICING 非法 JSON 静默忽略
- 状态: FIXED
- 位置: `apps/agent-server/src/usage.ts`（`rates()` 吞错）
- 问题: 配置写错时无任何提示，费用预估悄然缺失。
- 验收: 非法配置产生一条明确的告警日志（不泄露内容全文），行为仍降级为无估价。
- 验证: 354259d，Lint、类型检查和 122 项单测通过。覆盖空配置、非法 JSON、非法字段、重复加载脱敏及恢复合法配置。

### LP-014 附件/产物存 PostgreSQL bytea
- 状态: FIXED
- 位置: `run_files` 表、`store.ts`
- 问题: 单文件至 5MB 入库，DB 体积与备份压力线性膨胀；需求 8.2 建议产物走文件系统。
- 验收: 产物移出 PG（按 Session 隔离目录），下载归属校验与限额不回归。多用户开放前必须完成。
- 验证: 8fc963c，ADR-006。Lint、类型检查、构建、123 项单测、36 项隔离数据库集成测试、50 项 Chrome 回归通过。另用 7 个文件演练旧库拒绝启动、离线转换、逐字节比对及重启。未实测 Docker。

### LP-015 真实 provider 验证缺可重复自动化入口
- 状态: FIXED
- 位置: `tests/`、`package.json`、`docs/progress.md`
- 问题: 已有真实 DeepSeek 手工验收记录，SDK 自动化目前使用本地 Messages fixture；尚无显式开关控制、可重复执行的真实 provider 测试入口与对应自动化通过记录。
- 验收: 提供默认跳过、需显式开关及凭证的真实集成测试，明确费用和数据边界；覆盖流式输出、续接与关键工具，并留存脱敏通过记录，不将 fixture 当真实 provider 验收。
- 验证: 3cb3ea4 增加显式开关、默认跳过和凭据检查。168d572 的[真实直连记录](../docs/model-gateway.md)确认 `NAVI_LIVE_PROVIDER=1 pnpm test:provider` 在独立工作区通过（DeepSeek，11.84 秒）。[自动化用例](../tests/provider/live.test.ts)核对流式增量、SDK 续接和随机标记写入 code.txt。本次按历史证据校正，未重跑付费请求。故障切换另行验收。

---

## 非代码事项（人工确认，不由修复 Agent 处理）

- `.env` 中的模型 API key：确认从未出现在共享场合，否则轮换；生产化改 secrets 注入。
- Compose 中 Web 仍为 Vite dev server、三服务共用全量镜像：交付前换静态产物与精简镜像。
