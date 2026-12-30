# 系统架构与模块

[文档导航](README.md) · [核心概念](concepts.md) · [本地开发与测试](development.md) · [内部 HTTPS 部署](production.md)

## 一条消息如何执行

```mermaid
flowchart LR
    External[外部事件] -->|POST /v1/events| Control
    Web[Web] -->|HTTP| Control[Control Plane]
    Control -->|SSE| Web
    Control <-->|任务队列与事件| DB[(PostgreSQL)]
    Control -->|POST /execute| Agent[Agent Server 实例池]
    Agent --> SDK[Claude Agent SDK]
    Agent --> Codex[Codex App Server]
    Agent -->|工具调用| Sandbox[云端 Linux 沙箱]
    Agent --> Demo[离线演示]
    Agent -.->|可选追踪| Langfuse
```

一个会话（Session）可以包含多轮消息。每次发送消息会创建一次执行（Run）。控制面先保存请求，再分配执行实例。Agent Server 返回正文、思考和工具事件，控制面将状态与事件一起写入 PostgreSQL。浏览器通过 SSE 读取事件，刷新后从已保存的进度继续。断开订阅不会取消执行。执行节点中断后，平台保留已确认的结果，不会自动重放结果未知的操作。详见[调度与恢复](scheduling.md)。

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
| [身份与权限](../apps/control-plane/src/identity/index.ts) | 为登录、派发与长连接提供账号状态检查 | [认证与撤权](identity.md) |
| [调度器](../apps/control-plane/src/modules/scheduling/worker.ts) | 领取任务、协调过期租约 | [多实例调度与恢复](scheduling.md) |
| [实例选择](../apps/control-plane/src/domain/scheduling.ts) | 按当前负载和预留容量选择实例 | [调度策略](scheduling.md) |
| [写事务](../apps/control-plane/src/storage.ts) | 会话准入、Run 执行授权、检查点和结果发布 | [数据目录与备份](development.md#数据与备份) |
| [会话查询](../apps/control-plane/src/infrastructure/postgres/session-queries.ts) | 按身份读取历史、Run 和回执，[事件模块](../apps/control-plane/src/infrastructure/postgres/events.ts)负责游标、分页和通知 | [SSE 与幂等](api.md) |
| [执行输入](../apps/control-plane/src/infrastructure/postgres/run-input.ts) | 按租约装配恢复上下文、技能、附件和指定版本的产物 | [恢复与调度](scheduling.md) |
| [Agent Server](../apps/agent-server/src/execution/runner.ts) | 解析输入，通过 [Harness 注册表](../apps/agent-server/src/harness/registry.ts) 选择执行实现 | [模型配置与费用](models.md) · [Agent 注册与版本绑定](agents.md) |
| [追踪](../apps/agent-server/src/observability/tracing.ts) | 通过 OpenTelemetry 导出执行和工具记录 | [Langfuse 配置与排查](langfuse.md) |
| [共享协议](../packages/protocol/src/index.ts) | Zod 定义请求、Run 和事件结构，前后端共享校验与类型 | [事件格式](api.md#sse-断点续传) |

各工作区继承 [TypeScript 严格配置](../tsconfig.base.json)。参与开发前可查阅 [工程约定](../AGENTS.md)、[可靠性红线](../loop/LESSIONS.md)、[需求与验收标准](../enterprise-agent-infra-requirements.md) 和 [问题清单](../loop/ISSUES.md)。

## Web 静态扩展点

应用在构建时装配受信任的 React 组件。同一入口按注册表的键顺序渲染，键在该入口内唯一。删除注册项即可移除功能。扩展不需要另建生命周期、RPC 或插件加载器。

| 入口 | 现有实现 | 宿主和组件的分工 |
|---|---|---|
| [输入框附件来源](../apps/web/src/features/chat/contributions.tsx) | 本地文件选择器 | 仅在允许添加附件时挂载。新来源可调用 `addFile(file)` 加入待发送列表，沿用附件校验和用户确认发送流程。 |
| [工作区操作面板](../apps/web/src/features/workspace/panels.ts) | 上传文件、导入产物 | 宿主按会话写入权和卷状态控制入口，组件收到会话 ID、文件列表和刷新回调。写操作仍由服务端检查权限与版本。 |
| [时间线输出](../apps/web/src/features/chat/contributions.tsx) | 本轮工作区变更 | 组件按执行状态和变更标记决定是否显示，按需读取变更。正文和执行状态始终由宿主展示。 |

[渲染边界](../apps/web/src/shared/ui/Contributions.tsx)隔离每个组件的渲染异常。组件自行处理异步失败与取消。此边界不提供安全隔离。浏览器不加载用户脚本，也不能持有外部服务密钥。
