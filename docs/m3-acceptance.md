# M3 可靠性验收记录

[文档导航](README.md) · [验收要求](../enterprise-agent-infra-requirements.md) · [故障边界](../loop/LESSIONS.md)

2026-12-24 在 `1f43c2c` 基线上验证。新加的 T07、T09 故障注入连续两轮通过。已覆盖单机多进程的任务协调与恢复。后续 M4 已补充本地鉴权和共享文件恢复验证。已在同机共享目录验证过期实例写入隔离，真实服务商行为仍需单独验证。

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
| T01 | 配置式注册已覆盖 | [对话测试](../tests/e2e/chat.spec.ts) 和 [事件测试](../apps/control-plane/src/infrastructure/postgres/events.test.ts) 验证内置 Agent 的会话、Run、事件和历史查询。[注册测试](../tests/integration/agents.test.ts) 覆盖配置式 Agent 注册、路由与工具权限 |
| T02 | 通过 | [SDK 测试](../tests/unit/sdk.test.ts) 使用已安装的 Claude Agent SDK 和本地 Messages 服务检查第二轮请求中的历史 |
| T03 | 通过 | [实例池测试](../tests/integration/pool.test.ts) 核对两个并发会话在不同 Runtime 使用的 SDK 工作目录。测试程序并行写入同名文件，内容互不影响 |
| T04 | 通过 | [实例池测试](../tests/integration/pool.test.ts) 同键并发 6 次仅产生一个 Run 和一次模型请求。[重试测试](../tests/e2e/idempotency.spec.ts) 覆盖响应丢失和刷新 |
| T05 | 通过 | [对话测试](../tests/e2e/chat.spec.ts) 验证同一会话忙时，另一键提交返回 409 和 SESSION_BUSY |
| T06 | 通过 | [共享目录验收](workspace.md) 强杀第一轮实例后，另一实例续接正确历史，SDK 在新目录读取已发布的工作文件副本，两份文件内容均保留。仅验证单机共享卷 |
| T07 | 通过 | 见上方运行中强杀演练 |
| T08 | 通过 | [租约测试](../apps/control-plane/src/infrastructure/postgres/leases.test.ts) 和 [工作区测试](../tests/integration/fencing.test.ts) 让旧进程通过原文件描述符迟到写入。旧目录内容确实改变，过期提交被拒绝，下一轮读取的文件和 SDK 指针仍来自最新成功版本。仅验证受信任的同机共享存储 |
| T09 | 通过 | 见上方双控制面重启演练。[租约测试](../apps/control-plane/src/infrastructure/postgres/leases.test.ts) 另验证同一有效租约不能被两个领取者同时取得 |
| T10 | 通过 | [事件测试](../apps/control-plane/src/infrastructure/postgres/events.test.ts) 重启订阅服务后按序回放第 2 至 77 号事件。[浏览器测试](../tests/e2e/messages.spec.ts) 核对重连请求头和事件去重 |
| T11 | 通过 | [进程测试](idle.md) 验证正常结束、提前停止后的 SDK 子进程退出，以及文件保留和历史续接。当前按轮释放资源 |
| T12 | 通过 | [本地身份测试](../tests/integration/identity.test.ts) 覆盖同租户不同用户、不同租户同名用户，拒绝跨身份读写和下载。[目录测试](../tests/unit/workspace.test.ts) 覆盖路径检查。范围限受信任本机 |
| T13 | 通过 | [双实例测试](../tests/integration/pool.test.ts) 验证两个服务日志、追踪链接、两次模型调用、工具记录与敏感内容过滤。使用本地 OTLP 接收端 |
| T14 | 通过 | [排空测试](../tests/integration/drain.test.ts) 验证拒绝新任务、在途完成、超时中断和重启不重放。见[重启步骤](draining.md) |

## M4 本地身份与文件恢复回归

2026-12-24 通过 Lint、类型检查、构建、37 项单测、14 项串行集成测试和 9 项单人浏览器测试。额外用两个独立 Chrome 上下文验证 Basic 登录、提交、流式接收、刷新和跨用户历史隔离。未使用付费模型。共享文件由测试程序写入，未验证多机挂载和租约过期后的文件写入保护。

## 合并后回归

2026-12-24 合并后，Lint、类型检查、构建、29 项单测、13 项串行集成测试和 9 项浏览器测试通过。集成命令 `pnpm test:pool` 已包含整个 tests/integration 目录。未在 Docker 中执行。

## 初次执行记录

环境为 macOS arm64、Node.js 26.12.0、PostgreSQL 17.11 和本机 Chrome。未使用外部模型凭据，未验证跨主机部署。

| 检查 | 结果 |
| --- | --- |
| `pnpm lint`、`pnpm typecheck`、`pnpm build` | 通过 |
| `pnpm test` | 12 项通过 |
| `pnpm test:pool` | 基线套件 9 项通过 |
| `pnpm exec vitest run tests/integration/acceptance.test.ts` | 2 项均通过，两次运行分别耗时 21.21 秒和 20.96 秒 |
| `pnpm e2e` | 使用隔离服务，9 项通过 |
