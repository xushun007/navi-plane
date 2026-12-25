# 空闲 Session 的资源回收

[文档导航](README.md) · [会话目录](workspace.md) · [多实例调度](scheduling.md)

## 生命周期

每轮 Run 按需启动 Claude Agent SDK 子进程。[Adapter](../apps/agent-server/src/harness/claude/claude.ts) 在迭代结束、抛错或调用方提前停止消费时，通过 `finally` 调用 `stream.close()`。子进程异步退出，空闲 Session 不保留预热进程，因此没有额外的空闲 TTL 配置。Agent Server 本身继续运行，响应其他请求。

Agent Server 在执行流关闭时释放本机并发名额。控制面只认可状态为 `RUNNING` 且未过期、执行代次匹配的写入租约。终态 Run 留存的租约时间和 Runtime ID 不会为 Session 预留容量。下一轮重新调度，从最近一次成功发布的快照复制工作文件和 SDK 记录，在新目录续接。正常退出时清理临时目录，保留已发布的工作文件、历史和控制面文件卷中的附件与产物。

## 验收

在仓库根目录运行 `pnpm exec vitest run tests/integration/idle.test.ts`。测试使用已安装的 SDK、本地 Messages 模拟服务和临时会话目录，无需真实密钥或数据库。

1. 正常完成一轮，确认启动了 SDK 子进程，且进程及其标准流关闭后仍能读取工作目录中的文件。
2. 下一轮收到首个正文增量时停止消费，再次确认子进程关闭。
3. 启动新进程续接第一轮，检查实际请求包含已发布的历史、排除中断轮次的输入，并再次读取原文件。

测试通过 Node.js 诊断通道监听 SDK 直接启动的 `stream-json` 子进程，以 `close` 事件确认回收。每轮最多等待 5 秒用于断言。该时限仅用于测试。测试不覆盖宿主机强杀、任意外部工具派生进程或真实模型服务。跨实例故障切换另见 [数据库集成测试](development.md#运行数据库集成测试)。
