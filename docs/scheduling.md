# 多实例调度与恢复

[项目首页](../README.md) · [文档导航](README.md)

## 启动实例池

本地用 `pnpm dev:pool` 同时启动 Web、控制面和两个 Agent Server（4312、4313）。`pnpm dev` 仍启动单实例。Compose 默认运行 agent、agent-b 两个实例，共享 `sdkdata` 卷。升级时先停止旧进程，将控制面和 Agent Server 一起更新。

固定注册表由控制面进程环境 `AGENT_URLS` 提供，格式为逗号分隔的 HTTP(S) 源地址。未设置时回退到 `AGENT_URL` 或本机 4312。所有服务使用相同的 `AGENT_TOKEN`。每台 Agent Server 的 `AGENT_CAPACITY` 默认为 4，范围为 1 到 64。多实例须共享同一绝对路径下的 SDK 数据目录及相同模型配置。

## 选择执行实例

- 控制面在派发和查询时并行探测各节点，超时 1.5 秒。只向健康且模型指纹匹配的节点派发。PostgreSQL 事务内按已派发数与节点报告的活跃数中较大者计算占用率，优先选择占用率最低的节点，同负载时轮转。
- 满载或没有匹配的健康节点时，未派发任务留在队列，约每秒重试。提交满 180 秒仍未派发，下次检查返回 unavailable。排队截止不限制已派发任务的生成时间。获得派发许可后失联的任务进入 INTERRUPTED，不自动重发。下一轮可由其他节点从最近成功的 SDK 记录继续。
- 访问 [实例状态](http://127.0.0.1:4173/v1/runtimes) 查看每个槽位的健康状态、Runtime ID、活跃数和容量。Runtime ID 标识一次 Agent Server 进程生命周期，重启后变化。已派发的 Run 在执行详情和 Langfuse 元数据中均包含该 ID。

## 租约与故障恢复

多个控制面可共用 PostgreSQL 领取任务，每个控制面最多同时执行 4 个 Run。排队和执行中的任务均显示 RUNNING。租约过期后，未派发的任务可重新领取，已派发的任务进入 INTERRUPTED，需确认结果后再重试。详见 [Run 可靠性红线](../LESSIONS.md)。

租约有效期为 15 秒，每 2 秒续约。执行者写入时必须同时满足 Run 仍在运行、租约有效、fence 匹配。断开 SSE 仅关闭订阅，不会取消任务。

在本地离线会话中验证调度时，可以打开两个不同会话并同时发送消息，对照「执行详情」中的 Runtime ID 和 [实例状态](http://127.0.0.1:4173/v1/runtimes)。需要验证故障切换时运行 [专用测试库中的集成测试](development.md#运行数据库集成测试)。当前尚不支持跨主机 Workspace 恢复。

## 默认模型能力绑定

同地址、同模型的节点可以配置不同的 `NAVI_DEFAULT_SANDBOX`。开关直接参与默认模型 ref 的计算。多种默认目标同时在线时，`/v1/capabilities` 额外返回 `defaults`，原 `target` 仍是首选。客户端应提交所选版本的 ref。已绑定版本离线时 Web 禁止发送，排队任务沿用原截止规则，不向其他权限的节点派发。Agent Server 执行前再次核对本地模型、沙箱和工具配置。

节点必须声明 `executionProtocol: "workspace-v1-plan"` 才会进入候选池。任务计划增加了新的事件类型，升级时同步更新前后端和实例池。已有 Workspace v1 库启动时自动增加计划字段。更早的数据库请先阅读[重建说明](workspace.md#升级与恢复)。
