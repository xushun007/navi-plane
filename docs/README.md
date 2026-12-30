# Navi Plane 架构与模块

[项目首页](../README.md) · [本地开发与测试](development.md) · [内部 HTTPS 部署](production.md) · [里程碑进度](progress.md) · [验收记录](m3-acceptance.md) · [参考源码](references.md) · [Codex App Server](codex.md) · [阿里云沙箱与 AgenticFS 快速搭建](aliyun-sandbox.md)

[运维看板](api.md#运维看板) · [我的云沙箱](dashboard-sandboxes.md) · [异常诊断](incident-diagnostics.md) · [并发与排队](development.md#执行并发与排队) · [存储用量与清理预演](storage-report.md) · [执行可靠性回归](reliability.md)

## 一条消息如何执行

```mermaid
flowchart LR
    External[外部事件] -->|POST /v1/events| Control
    Web[Web] -->|HTTP| Control[Control Plane]
    Control -->|SSE| Web
    Control <-->|任务队列与事件| DB[(PostgreSQL)]
    Control -->|POST /execute| Agent[Agent Server 实例池]
    Agent --> SDK[Claude Agent SDK]
    Agent --> Demo[离线演示]
    Agent -.->|可选追踪| Langfuse
```

一次对话对应一个 Session，每轮发送创建一个 Run。控制面先保存请求，再分配执行实例。Agent Server 返回正文、思考和工具事件，控制面将状态与事件一起写入 PostgreSQL。浏览器通过 SSE 读取事件，刷新后从已保存的进度继续。

[HTTP 事件触发](http-events.md)复用上述执行链路，支持按来源和事件 ID 去重。

## 从任务到交付

1. 在[任务中心](tasks.md)创建业务任务，明确输入版本、交付物和验收标准。跨会话运行情况在「执行记录」中查看。
2. 展开[交付验证](verification.md)检查测试和构建的退出证据，遇到未验证项时，在可信工作树复验对应版本。
3. 使用[Git 交付工具](git-delivery.md)审阅变更，逐次确认提交、分支推送和草稿 PR。不会从云端沙箱自动发布。

## 模块与代码入口

目录归属和导入规则见 [ADR-004](../loop/ADR.md#adr-004)，后续调整见 [架构演进](../loop/ARCHITECTURE.md)。

| 模块 | 职责 | 详细说明 |
| --- | --- | --- |
| [Web](../apps/web/src/features/chat/useChat.ts) | React、Vite 和 assistant-ui，通过 ExternalStoreRuntime 将 Run 转换为消息 | [对话、附件与下载](chat.md) |
| [Control Plane](../apps/control-plane/src/http/app.ts) | Fastify 接收请求，管理会话、执行状态和订阅 | [API、幂等与 SSE](api.md) |
| [调度器](../apps/control-plane/src/modules/scheduling/worker.ts) | 领取任务、协调过期租约 | [多实例调度与恢复](scheduling.md) |
| [实例选择](../apps/control-plane/src/domain/scheduling.ts) | 按当前负载和预留容量选择实例 | [调度策略](scheduling.md) |
| [写事务](../apps/control-plane/src/storage.ts) | 会话准入、Run 执行授权、检查点和结果发布 | [数据目录与备份](development.md#数据与备份) |
| [会话查询](../apps/control-plane/src/infrastructure/postgres/session-queries.ts) | 按身份读取历史、Run 和回执，[事件模块](../apps/control-plane/src/infrastructure/postgres/events.ts)负责游标、分页和通知 | [SSE 与幂等](api.md) |
| [执行输入](../apps/control-plane/src/infrastructure/postgres/run-input.ts) | 按租约装配恢复上下文、技能、附件和指定版本的产物 | [恢复与调度](scheduling.md) |
| [Agent Server](../apps/agent-server/src/execution/runner.ts) | 解析输入，通过 [Harness 注册表](../apps/agent-server/src/harness/registry.ts) 选择执行实现 | [模型配置与费用](models.md) · [Agent 注册与版本绑定](agents.md) |
| [追踪](../apps/agent-server/src/observability/tracing.ts) | 通过 OpenTelemetry 导出执行和工具记录 | [Langfuse 配置与排查](langfuse.md) |
| [共享协议](../packages/protocol/src/index.ts) | Zod 定义请求、Run 和事件结构，前后端共享校验与类型 | [事件格式](api.md#sse-断点续传) |

运行与安全指南包括 [会话历史与中断恢复](context.md)、[本地多用户认证](identity.md)、[排空与重启](draining.md)、[SDK 会话目录](workspace.md)、[空闲回收](idle.md) 、[Office 附件限制](attachments.md) 和 [HTML 产物](artifacts.md)。

各工作区继承 [TypeScript 严格配置](../tsconfig.base.json)。参与开发前可查阅 [工程约定](../AGENTS.md)、[可靠性红线](../loop/LESSIONS.md)、[需求与验收标准](../enterprise-agent-infra-requirements.md) 和 [问题清单](../loop/ISSUES.md)。
