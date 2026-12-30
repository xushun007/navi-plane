# 执行可靠性回归

[文档导航](README.md)

在仓库根目录安装依赖后，准备一个专用 PostgreSQL 测试库。连接用户需要在该库创建 schema 的权限。

```sh
NAVI_TEST_DATABASE_URL=postgres://navi@127.0.0.1:55437/navi_test pnpm test:reliability
```

[入口脚本](../scripts/reliability.ts)只接受显式指定的测试库，不回退到 `DATABASE_URL`。每次生成独立 schema，检查连接实际使用的 `search_path`，将临时 HOME 和存储目录传给测试进程。脚本在正常退出或测试失败后清理这次生成的 schema 和临时目录。不要用生产库，PostgreSQL 通知和部分迁移锁仍按库共享。强杀整个测试进程可能留下测试资源。

第一组执行 SDK 直连断流用例，按名称过滤同文件的其余场景。第二组串行执行故障回归。任何一组失败都会返回非零退出码。采用本机多进程、真实 PostgreSQL、离线执行器和直连本地 Messages 服务的 Claude Agent SDK。无需外部模型、云沙箱、网关二进制或 Compose。

| 故障 | 验收要点 | 证据 |
| --- | --- | --- |
| 多账号抢占、节点维护 | 控制面共享并发上限，暂停后保留在途请求，过期操作失效 | [并发](../tests/integration/governance.test.ts)、[接单](../tests/integration/runtime-admission.test.ts) |
| 诊断信息越权 | 账号之间隔离会话、事件和看板数据，只展示已核实的执行记录 | [身份](../tests/integration/identity.test.ts)、[看板](../tests/integration/dashboard.test.ts)、[诊断](../tests/integration/incident-diagnostics.test.ts) |
| 长会话遗漏首轮内容 | Claude SDK 连续 21 轮，验证本机 Messages 请求中的首轮标记，最后一轮写回文件 | [本机验收](../tests/provider/offline-probe.test.ts) |
| 工具执行后模型连接断开 | 分开统计 SDK 上游重试和工具实际调用次数，已批准的工具只执行一次 | [直连断流](../tests/gateway/sdk.test.ts) |
| 排队期间停用账号或账号文件无效 | 等待派发锁结束后复核，拒绝时无执行请求且不占用 Token。已授权的请求可以完成 | [撤权](../tests/integration/execution-authorization.test.ts) |
| 多个控制面争用同一份额度 | 按账号和租户限制预留。明确拒绝启动时释放，取消和用量异常保留待核对记录 | [配额](../tests/integration/token-quota.test.ts)、[升级](../tests/integration/schema-migrations.test.ts) |
| Agent 进程中途退出、节点排空 | 保留已落库正文，区分完成与中断，拒绝新派发 | [T07](../tests/integration/acceptance.test.ts)、[排空](../tests/integration/drain.test.ts) |
| 控制面重启、并发领取 | 两个控制面竞争时，未派发的队列任务成功执行一次，已授权且结果不明的执行进入中断 | [T09](../tests/integration/acceptance.test.ts)、[租约](../apps/control-plane/src/infrastructure/postgres/leases.test.ts) |
| 工具成功、正文完整，但最终确认帧被截断 | 本地代理先核实执行器发出了完成帧，再截断该帧。控制面保留工具结果和正文，状态为 INTERRUPTED。重启后用同一幂等键重试只返回原记录 | [截断测试](../tests/integration/acceptance.test.ts) |
| 租约过期后旧进程仍可写文件 | 迟到结果不可发布，恢复节点校验归属与检查点 | [T08](../tests/integration/fencing.test.ts)、[工作区交接](../tests/integration/workspace-handoff.test.ts) |
| 沙箱断联或工作区不可用 | 阻止重复写入，缺失工作区时停止模型调用，恢复时核对模型实际收到的历史 | [沙箱](../tests/integration/sandbox.test.ts)、[访问](../tests/unit/sandbox-access.test.ts)、[上下文](../tests/integration/context.test.ts) |
| SSE 断线与重复提交 | 已提交事件按游标跨页补读，续接请求并发重试只创建一次 | [Run](../apps/control-plane/src/infrastructure/postgres/events.test.ts)、[Task](../tests/integration/task-events.test.ts)、[续接](../tests/integration/continuation.test.ts) |

运行时间受真实租约到期和进程启动影响。失败时先检查报错用例、Run 状态与派发次数。出现 INTERRUPTED 时需核对外部操作结果，禁止根据缺失回执自动重放。此回归不验证真实账号跨主机交接、云服务计费或生产环境负载。

## 调度基线

在上述专用库中独立运行，不需要启动开发服务。

```sh
NAVI_TEST_DATABASE_URL=postgres://navi@127.0.0.1:55437/navi_test pnpm test:load
```

[固定负载](../tests/load/scheduler.test.ts)向两个控制面交替并发提交同一账号的 24 个独立计算请求。单个本机 Agent Server 有 4 个名额，使用离线模型。代理独立统计每个 Run 的派发次数。只有每个请求均成功、计算结果逐条匹配且各派发一次时才输出 `NAVI_LOAD` JSON。临时 schema 内给事件增加观测时间，所有指标使用 PostgreSQL 时钟。

| 指标 | 计算方式 |
| --- | --- |
| `queueP95Ms` | 从 Run 插入到写入 run.started 事件，含预检 |
| `totalP95Ms` | 从 Run 插入到写入终态，含排队 |
| `runsPerSecond` | 成功数除以首条插入到最后完成的秒数 |
| `slotUsePercent` | 所有派发至完成的时长之和占窗口内 4 个执行名额总时长的百分比 |

在同一隔离库配置下运行 `pnpm test:capacity`，两个控制面使用同一份含 500 个随机测试账号的临时文件。依次突发提交 8、24、48 个请求，每批每个账号提交一次，等待整批结束后再启动下一批。保持 4 个执行名额、关闭配额，验证具名账号认证、调度与执行结果。输出的 accounts 是账号文件大小（条数），samples 是当批请求数。计时从数据库插入开始，不含 HTTP 认证。CPU 和内存需要另行采样。

比较版本时保持硬件、数据库和后台负载一致，保留提交号及多次运行结果。名额占用率只反映调度资源。离线计算的流式延迟不能推算真实模型吞吐，测试不设生产时延阈值。

## 外部验收

- [双主机交接](workspace.md#双主机交接验收)检查真实工作树。[异凭据拒绝](workspace.md#双主机检查点sdk-历史与异凭据拒绝)还要验证原账号恢复、SDK 历史和实例释放。需独立证明主机和云账号不同。
- [真实模型验收](models.md#真实模型自动验收)可选择 21 轮模式。记录提交、模型名、轮次及结果，不把跳过或模拟服务成功计入真实验收。
- 以上操作可能计费，两个本地命令均不会触发它们。
