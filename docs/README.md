# NaviPlane 文档

[项目首页](../README.md) · [快速上手](quickstart.md) · [核心概念](concepts.md) · [系统架构](architecture.md)

## 从这里开始

| 我想做什么 | 阅读顺序 |
| --- | --- |
| 第一次体验 | [启动本地工作台](quickstart.md) → [完成第一个任务](quickstart.md#第一个任务) |
| 让智能体处理资料 | [接入模型](models.md) → [上传附件](chat.md) → [查看交付文件](artifacts.md) |
| 让智能体在云端写代码 | [配置 Linux 沙箱](sandbox.md) → [准备工具环境](environment.md) → [复用工作区](workspace.md#云端-workspace) |
| 跟踪一项工作直到交付 | [创建任务](tasks.md) → [核对执行证据](verification.md) → [下载项目包](task-archive.md) |
| 在团队内试用 | [确认适用范围](production.md) → [配置账号](identity.md) → [验证部署](production.md#发布验收) |

## 使用指南

- **会话**　[发消息与管理文件](chat.md) · [Office 附件限制](attachments.md) · [中断后继续](context.md) · [复用项目背景](api.md#复用项目背景)
- **任务**　[阶段、调度与验收](tasks.md) · [交付验证](verification.md) · [任务项目包](task-archive.md) · [Git 交付](git-delivery.md)
- **文件**　[工作区与恢复](workspace.md) · [HTML 预览与多文件项目](artifacts.md)

## 配置与扩展

- **智能体**　[模型与费用](models.md) · [Agent 注册与版本绑定](agents.md) · [Codex App Server](codex.md) · [Skill 和 MCP](capabilities.md)
- **云环境**　[沙箱配置与生命周期](sandbox.md) · [阿里云与 AgenticFS 搭建](aliyun-sandbox.md) · [工具环境检查](environment.md)
- **应用集成**　[HTTP API 与 SSE](api.md) · [订阅任务事件](api.md#订阅任务事件) · [外部事件触发](http-events.md)

## 部署与运维

| 场景 | 指南 |
| --- | --- |
| 部署与访问 | [单机 HTTPS 部署](production.md) · [身份与撤权](identity.md) · [并发限制](development.md#执行并发与排队) · [每日额度](development.md#每日-token-配额) |
| 运行缓慢或中断 | [运维看板](api.md#运维看板) · [异常诊断](incident-diagnostics.md) · [执行超时](models.md#执行超时) · [Langfuse 追踪](langfuse.md) |
| 资源与数据 | [沙箱占用](dashboard-sandboxes.md) · [空闲回收](idle.md) · [存储盘点](storage-report.md) · [数据与备份](development.md#数据与备份) |
| 维护执行节点 | [调度与恢复](scheduling.md) · [排空与重启](draining.md) · [可靠性与容量测试](reliability.md) |

## 常见问题

| 遇到的情况 | 先检查什么 |
| --- | --- |
| 页面打不开 | [服务状态和端口占用](development.md#启动排查) |
| 能打开页面，无法发送消息 | [模型配置是否生效](models.md#在网页中验证) |
| 刷新后不知道任务是否还在运行 | [断线与重试](chat.md#断线与重试)，先核对原提交，避免重复执行 |
| 工作区里有文件，但看不到下载入口 | [区分工作文件与交付产物](workspace.md#临时验证工作文件和交付产物) |
| 沙箱显示「待核对」 | [检查实例归属与写入状态](dashboard-sandboxes.md) |

## 开发与设计

- [源码启动与测试](development.md) · [工程约定](../AGENTS.md) · [模块与代码入口](architecture.md#模块与代码入口) · [参考项目](references.md)
- [路线图](../loop/ROADMAP.md) · [架构决策](../loop/ADR.md) · [架构评审](../loop/ARCHITECTURE.md) · [已知问题](../loop/ISSUES.md) · [可靠性经验](../loop/LESSIONS.md)

## 历史记录

以下记录保留当时的版本与验收范围。当前部署方式和配置以对应指南为准。

[里程碑进度](progress.md) · [M3 可靠性](m3-acceptance.md) · [M08 能力集成](m08-acceptance.md) · [M09 模型网关](model-gateway.md) · [原始需求](../enterprise-agent-infra-requirements.md)
