# Navi Plane 架构与模块

[项目首页](../README.md) · [本地开发与测试](development.md) · [里程碑进度](progress.md) · [验收记录](m3-acceptance.md) · [参考源码](references.md)

## 一条消息如何执行

```mermaid
flowchart LR
    Web[Web] -->|HTTP| Control[Control Plane]
    Control -->|SSE| Web
    Control <-->|任务队列与事件| DB[(PostgreSQL)]
    Control -->|POST /execute| Agent[Agent Server 实例池]
    Agent --> SDK[Claude Agent SDK]
    Agent --> Demo[离线演示]
    Agent -.->|可选追踪| Langfuse
```

一次对话对应一个 Session，每轮发送创建一个 Run。控制面先保存请求，再分配执行实例。Agent Server 返回正文、思考和工具事件，控制面将状态与事件一起写入 PostgreSQL。浏览器通过 SSE 读取事件，刷新后从已保存的进度继续。

## 模块与代码入口

目录归属和导入规则见 [ADR-004](../loop/ADR.md#adr-004)，后续调整见 [架构演进](../loop/ARCHITECTURE.md)。

| 模块 | 职责 | 详细说明 |
| --- | --- | --- |
| [Web](../apps/web/src/features/chat/useChat.ts) | React、Vite 和 assistant-ui，通过 ExternalStoreRuntime 将 Run 转换为消息 | [对话、附件与下载](chat.md) |
| [Control Plane](../apps/control-plane/src/http/app.ts) | Fastify 接收请求，管理会话、执行状态和订阅 | [API、幂等与 SSE](api.md) |
| [调度器](../apps/control-plane/src/modules/scheduling/worker.ts) | 领取任务、选择实例、协调过期租约 | [多实例调度与恢复](scheduling.md) |
| [控制面领域规则](../apps/control-plane/src/domain/) | 选择实例、判断请求是否相同、核验执行输入、计算工作区版本和沙箱用量 | [ADR-009](../loop/ADR.md#adr-009) |
| [存储入口](../apps/control-plane/src/storage.ts) | [PostgreSQL](../apps/control-plane/src/infrastructure/postgres/) 保存会话、Run、文件元数据和事件，文件内容保存在持久目录 | [数据目录与备份](development.md#数据与备份) |
| [Agent Server](../apps/agent-server/src/execution/runner.ts) | 解析输入，运行 Claude Agent SDK 或离线演示 | [模型配置与费用](models.md) · [Agent 注册与版本绑定](agents.md) |
| [追踪](../apps/agent-server/src/observability/tracing.ts) | 通过 OpenTelemetry 导出执行和工具记录 | [Langfuse 配置与排查](langfuse.md) |
| [共享协议](../packages/protocol/src/index.ts) | Zod 定义请求、Run 和事件结构，前后端共享校验与类型 | [事件格式](api.md#sse-断点续传) |

运行与安全指南包括 [会话历史与中断恢复](context.md)、[本地多用户认证](identity.md)、[排空与重启](draining.md)、[SDK 会话目录](workspace.md)、[空闲回收](idle.md) 、[Office 附件限制](attachments.md) 和 [HTML 产物](artifacts.md)。

各工作区继承 [TypeScript 严格配置](../tsconfig.base.json)。参与开发前可查阅 [工程约定](../AGENTS.md)、[可靠性红线](../LESSIONS.md)、[需求与验收标准](../enterprise-agent-infra-requirements.md) 和 [问题清单](../loop/issue.md)。
