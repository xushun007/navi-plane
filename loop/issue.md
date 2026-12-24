# Issue Loop

评估发现的问题清单。修复 Agent 按此文件循环工作，状态以本文件为唯一记录。

## 工作流（修复 Agent 必须遵守）

1. 选取一条 `状态: OPEN` 的 issue，优先 P0，将其改为 `IN_PROGRESS`。
2. 修复范围收敛在该 issue 的验收标准内，不混入无关改动。
3. 运行相关 lint / typecheck / test 通过后，改为 `FIXED`，并在「验证」行填写 commit 与测试证据。
4. 无法修复或决定不修：改为 `WONTFIX` 并在「验证」行写明原因。
5. 只允许修改「状态」「验证」两行；问题描述与验收标准由评估方维护。
6. 每个 issue 一次独立 commit，message 用英文，如 `fix(lp-006): bound actual zip output size`。

状态取值：`OPEN` / `IN_PROGRESS` / `FIXED` / `WONTFIX`

---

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

### LP-004 写放大与 SSE 全量快照广播
- 状态: OPEN
- 位置: `apps/control-plane/src/execute.ts`、`store.ts`、SSE 路由
- 问题: 每个 text_delta 一次整行 UPDATE；SSE 每 80ms 推全量 Run（answer/thinking 全文），长回复下 DB 写与带宽 O(n²) 增长。
- 验收: delta 批量合并写；SSE 改事件通知（LISTEN/NOTIFY 或进程内通知）替代轮询；DB 仍为权威。
- 验证: —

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
- 状态: OPEN
- 位置: `apps/control-plane/src/001–005.sql`、启动循环执行
- 问题: `IF NOT EXISTS` 只能加表加列，无版本记录，无法改列/约束，多实例启动重复执行。
- 验收: 引入 drizzle-kit（或等效）带版本表的迁移机制，现有 schema 可基线化。
- 验证: —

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

## P2 — 边界与工程收尾

### LP-011 SSE 断开检测不可靠
- 状态: OPEN
- 位置: `apps/control-plane/src/index.ts` SSE 循环（依赖 `out.destroyed`）
- 问题: 客户端 abort 后向已销毁流 write 可能触发未处理 error 事件。
- 验收: 监听请求 close 事件退出循环；客户端异常断开无未处理错误。
- 验证: —

### LP-012 Agent Server 无并发 Run 上限
- 状态: OPEN
- 位置: `apps/agent-server/src/index.ts`
- 问题: 每 Run 一个 SDK 子进程，无上限，多会话可耗尽资源。
- 验收: 并发上限 + 超限明确拒绝（可排队策略由评估方确认后实施）。
- 验证: —

### LP-013 MODEL_PRICING 非法 JSON 静默忽略
- 状态: OPEN
- 位置: `apps/agent-server/src/usage.ts`（`rates()` 吞错）
- 问题: 配置写错时无任何提示，费用预估悄然缺失。
- 验收: 非法配置产生一条明确的告警日志（不泄露内容全文），行为仍降级为无估价。
- 验证: —

### LP-014 附件/产物存 PostgreSQL bytea
- 状态: OPEN
- 位置: `run_files` 表、`store.ts`
- 问题: 单文件至 5MB 入库，DB 体积与备份压力线性膨胀；需求 8.2 建议产物走文件系统。
- 验收: 产物移出 PG（按 Session 隔离目录），下载归属校验与限额不回归。多用户开放前必须完成。
- 验证: —

### LP-015 缺真实 provider 自动化集成验证记录
- 状态: OPEN
- 位置: `tests/`（sdk.test.ts 为本地 fixture）
- 问题: 真实 SDK 已用 fixture 验证，但无真实模型凭证下的集成验证记录（AGENTS.md 完成标准）。
- 验收: 提供可重复执行、需显式凭证开关的真实集成测试，并留存一次通过记录。
- 验证: —

---

## 非代码事项（人工确认，不由修复 Agent 处理）

- `.env` 中的模型 API key：确认从未出现在共享场合，否则轮换；生产化改 secrets 注入。
- Compose 中 Web 仍为 Vite dev server、三服务共用全量镜像：交付前换静态产物与精简镜像。