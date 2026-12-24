# M3 可靠性验收记录

[文档导航](README.md) · [验收要求](../enterprise-agent-infra-requirements.md) · [故障边界](../LESSSIONS.md)

2026-12-24 在 `1f43c2c` 基线上验证。新加的 T07、T09 故障注入连续两轮通过。已覆盖单机多进程的任务协调与恢复。共享文件写入隔离、多用户鉴权和真实服务商行为需要单独验证。

## 复现进程故障

在支持 SIGKILL 的本地开发机执行，先按 [本地开发](development.md) 启动 PostgreSQL。第一次运行创建专用空库。测试会领取该库中的任务，运行时不要让其他服务或测试套件使用同一个库。

```sh
pnpm install --frozen-lockfile
createdb -h 127.0.0.1 -p 55437 -U navi navi_m3_accept
export NAVI_TEST_DATABASE_URL=postgres://navi@127.0.0.1:55437/navi_m3_accept
pnpm exec vitest run tests/integration/acceptance.test.ts
```

[测试程序](../tests/integration/acceptance.test.ts) 在回环地址启动独立的 Agent Server、控制面和 HTTP 代理。代理按 Run ID 统计发往 `/execute` 的请求，避免仅凭最终状态推断派发次数。测试使用离线演示，不需要模型和追踪凭据。未设置 `NAVI_TEST_DATABASE_URL` 时跳过。

| 演练 | 操作 | 观测结果 |
| --- | --- | --- |
| T07 | 确认运行中且已输出部分正文，强杀 Agent Server。启动替代进程，再用相同提交键投递 | 10 秒断言窗口内进入 INTERRUPTED，保留已有正文，重投返回原 Run，代理只观察到一次派发 |
| T09 | 占满 4 个执行槽，提交第 5 个 Run 后强杀控制面，同时启动两个替代控制面 | 两个新进程就绪时原 4 个 Run 仍在运行，租约过期后进入 INTERRUPTED。第 5 个 Run 成功返回 `24 × 7 = 168`。5 个 Run 各派发一次 |

T09 的排队任务等待容量时可能经历多次领取和释放，fence 会变化。验收分别检查数据库中的租约互斥和代理记录的实际派发次数。这两项测试均未执行有外部副作用的工具。

## 验收矩阵

| 编号 | 结论 | 证据与范围 |
| --- | --- | --- |
| T01 | 部分覆盖 | [对话测试](../tests/e2e/chat.spec.ts) 和 [事件测试](../apps/control-plane/src/events.test.ts) 验证内置 Agent 的会话、Run、事件和历史查询。未验证自定义 Agent 注册 |
| T02 | 通过 | [SDK 测试](../tests/unit/sdk.test.ts) 使用已安装的 Claude Agent SDK 和本地 Messages 服务检查第二轮请求中的历史 |
| T03 | 部分覆盖 | [实例池测试](../tests/integration/pool.test.ts) 验证并发会话分配到不同 Runtime，续接时上下文不串用。[文件测试](../tests/e2e/files.spec.ts) 验证跨会话下载被拒绝。未覆盖多实例并发写共享文件 |
| T04 | 通过 | [实例池测试](../tests/integration/pool.test.ts) 同键并发 6 次仅产生一个 Run 和一次模型请求。[重试测试](../tests/e2e/idempotency.spec.ts) 覆盖响应丢失和刷新 |
| T05 | 通过 | [对话测试](../tests/e2e/chat.spec.ts) 验证同一会话忙时，另一键提交返回 409 和 SESSION_BUSY |
| T06 | 部分覆盖 | [实例池测试](../tests/integration/pool.test.ts) 强杀实例后，另一进程从共享 SDK 目录续接历史。未验证任意 Workspace 文件恢复 |
| T07 | 通过 | 见上方运行中强杀演练 |
| T08 | 部分覆盖 | [租约测试](../apps/control-plane/src/leases.test.ts) 验证旧令牌不能更新正文、思考、工具状态、产物和会话指针。数据库保护之外的 Workspace 写入仍需单独验收 |
| T09 | 通过 | 见上方双控制面重启演练。[租约测试](../apps/control-plane/src/leases.test.ts) 另验证同一有效租约不能被两个领取者同时取得 |
| T10 | 通过 | [事件测试](../apps/control-plane/src/events.test.ts) 重启订阅服务后按序回放第 2 至 77 号事件。[浏览器测试](../tests/e2e/messages.spec.ts) 核对重连请求头和事件去重 |
| T11 | 待验收 | 尚需验证空闲 TTL 到期后进程和绑定被释放，会话与文件可恢复 |
| T12 | 部分覆盖 | [文件输入测试](../tests/unit/files.test.ts) 验证不安全路径被拒绝。文件归属校验无法证明不同用户的访问隔离 |
| T13 | 部分覆盖 | [追踪测试](../tests/unit/tracing.test.ts) 验证本地导出、Run 关联及内容开关。完整日志链路与脱敏需补充验证 |
| T14 | 待验收 | 已验证强杀后实例被摘除，仍需单独验证主动排空时拒绝新任务和收尾在途任务 |

## 执行记录

环境为 macOS arm64、Node.js 26.12.0、PostgreSQL 17.11 和本机 Chrome。未使用外部模型凭据，未验证跨主机部署。

| 检查 | 结果 |
| --- | --- |
| `pnpm lint`、`pnpm typecheck`、`pnpm build` | 通过 |
| `pnpm test` | 12 项通过 |
| `pnpm test:pool` | 基线套件 9 项通过 |
| `pnpm exec vitest run tests/integration/acceptance.test.ts` | 2 项均通过，两次运行分别耗时 21.21 秒和 20.96 秒 |
| `pnpm e2e` | 使用隔离服务，9 项通过 |
