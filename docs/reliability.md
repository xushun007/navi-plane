# 执行可靠性回归

在仓库根目录安装依赖后，准备一个专用 PostgreSQL 测试库。连接用户需要在该库创建 schema 的权限。

```sh
NAVI_TEST_DATABASE_URL=postgres://navi@127.0.0.1:55437/navi_test pnpm test:reliability
```

[入口脚本](../scripts/reliability.ts)只接受显式指定的测试库，不回退到 `DATABASE_URL`。每次生成独立 schema，检查连接实际使用的 `search_path`，将临时 HOME 和存储目录传给测试进程。脚本在正常退出或测试失败后清理这次生成的 schema 和临时目录。不要用生产库，PostgreSQL 通知和部分迁移锁仍按库共享。强杀整个测试进程可能留下测试资源。

第一组执行 SDK 直连断流用例，按名称过滤同文件的其余场景。第二组串行执行故障回归。任何一组失败都会返回非零退出码。采用本机多进程、真实 PostgreSQL、离线执行器和直连本地 Messages 服务的 Claude Agent SDK。无需外部模型、云沙箱、网关二进制或 Compose。

| 故障 | 验收要点 | 证据 |
| --- | --- | --- |
| 工具执行后模型连接断开 | 分开统计 SDK 上游重试和工具实际调用次数，已批准的工具只执行一次 | [直连断流](../tests/gateway/sdk.test.ts) |
| Agent 进程中途退出、节点排空 | 保留已落库正文，区分完成与中断，拒绝新派发 | [T07](../tests/integration/acceptance.test.ts)、[排空](../tests/integration/drain.test.ts) |
| 控制面重启、并发领取 | 两个控制面竞争时，未派发的队列任务成功执行一次，已授权且结果不明的执行进入中断 | [T09](../tests/integration/acceptance.test.ts)、[租约](../apps/control-plane/src/infrastructure/postgres/leases.test.ts) |
| 工具成功、正文完整，但最终确认帧被截断 | 本地代理先核实执行器发出了完成帧，再截断该帧。控制面保留工具结果和正文，状态为 INTERRUPTED。重启后用同一幂等键重试只返回原记录 | [截断测试](../tests/integration/acceptance.test.ts) |
| 租约过期后旧进程仍可写文件 | 迟到结果不可发布，恢复节点校验归属与检查点 | [T08](../tests/integration/fencing.test.ts)、[工作区交接](../tests/integration/workspace-handoff.test.ts) |
| 沙箱断联或工作区不可用 | 阻止重复写入，缺失工作区时停止模型调用，恢复时核对模型实际收到的历史 | [沙箱](../tests/integration/sandbox.test.ts)、[访问](../tests/unit/sandbox-access.test.ts)、[上下文](../tests/integration/context.test.ts) |
| SSE 断线与重复提交 | 已提交事件按游标跨页补读，续接请求并发重试只创建一次 | [Run](../apps/control-plane/src/infrastructure/postgres/events.test.ts)、[Task](../tests/integration/task-events.test.ts)、[续接](../tests/integration/continuation.test.ts) |

运行时间受真实租约到期和进程启动影响。失败时先检查报错用例、Run 状态与派发次数。出现 INTERRUPTED 时需核对外部操作结果，禁止根据缺失回执自动重放。此回归不验证真实账号跨主机交接、云服务计费或生产环境负载。
