# Agent Server 排空与重启

[文档导航](README.md) · [多实例调度](scheduling.md)

## 滚动重启

先访问 [实例状态](http://127.0.0.1:4173/v1/runtimes)，记录要重启的实例槽位及 Runtime ID。保持数据库、控制面和另一个健康实例运行。用 Compose 单独更新一个实例。

```sh
docker compose up -d --build --no-deps --force-recreate agent
```

等待该槽位恢复健康且 Runtime ID 已更新，再对 `agent-b` 执行同一命令。若唯一健康实例正在排空，新请求会留在队列，等待可用实例或超时。

## 排空行为

1. Agent Server 收到 `SIGTERM` 或 `SIGINT` 后停止接单。在途任务尚未结束时，已认证的健康探测和新执行请求返回 HTTP 503。控制面下一次探测时会跳过该实例。
2. 已接收的流继续执行。最后一条流结束后，服务关闭 HTTP 监听并执行关闭钩子。空闲实例会直接关闭，探测可能直接遇到连接失败。
3. 超过 `AGENT_DRAIN_MS` 时，进程对剩余任务发出取消信号并断开连接。控制面将没有收到终态的 Run 标为 `INTERRUPTED`，保留已持久化的输出。派发许可已经提交的请求也可能在进程切换时遇到拒绝，控制面不会自动重发。人工核对结果后再决定是否重试。

排空时间从首次信号开始计算，重复信号不延长时限。默认 180000 毫秒，可设置为 1 至 180000 的整数。控制面的[执行超时](models.md#执行超时)独立计时，默认空闲 3 分钟、总计 30 分钟。排空不会重置它们。即使持续输出，排空时限到达时仍会断开连接。排空时限过后还保留至多 10 秒清理时间，进程仍未退出时以退出码 1 结束。Compose 两个实例使用 init 转发信号，停止宽限期为 195 秒。

本地启动时在进程环境中设置 `AGENT_DRAIN_MS`。Compose 从根目录 `.env` 或终端环境读取该变量。排空依赖 Node 事件循环处理信号，`SIGKILL` 和进程崩溃由 [租约与故障恢复](scheduling.md#租约与故障恢复) 处理。

## T14 回归

将 `NAVI_TEST_DATABASE_URL` 指向专用 PostgreSQL 测试库，确保没有其他控制面正在消费该库的队列。

```sh
NAVI_TEST_DATABASE_URL=postgres://navi@127.0.0.1:55437/navi_test pnpm exec vitest run tests/integration/drain.test.ts
```

测试运行独立的控制面和 Agent Server 进程，使用离线演示任务，验证正常排空、探测摘除、同端口重启、旧实例 ID 拒绝及超时中断。测试未覆盖容器运行时或真实模型计费行为。
