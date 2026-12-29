<h1 align="center">
  <img src="docs/assets/navi-plane.svg" width="100%" alt="Navi Plane">
</h1>

<p align="center">
  <strong>可自托管的 AI Agent 平台，从多轮对话到分阶段交付。</strong>
</p>

<p align="center">
  <a href="#快速启动">快速启动</a> ·
  <a href="#第一个任务">第一个任务</a> ·
  <a href="#系统架构">系统架构</a> ·
  <a href="docs/README.md">文档中心</a> ·
  <a href="docs/progress.md">项目进度</a>
</p>

在 Navi Plane 中，你可以和 Agent 一起分析文件、编写报告或修改代码。需要跟踪交付时，创建一个独立任务，约定输入版本和验收标准，再逐轮检查结果。

| 能力 | 你可以做什么 |
| --- | --- |
| [对话与工作区](docs/chat.md) | 上传资料，执行中追加要求，刷新后继续查看进度，预览和下载[交付文件](docs/artifacts.md)。 |
| [任务编排](docs/tasks.md) | 拆分阶段、设置前置任务和启动时间，限制执行次数，并在每轮开始前检查 Token 和费用。 |
| [规划与评审](docs/tasks.md#模型规划与独立评审) | 让独立会话中的 Agent 起草计划、评估交付证据。你可以修改计划、退回结果或确认交付。 |
| [执行与扩展](docs/agents.md) | 使用 Claude Agent SDK，按需接入 [Codex](docs/codex.md)、[技能与 MCP](docs/capabilities.md) 或[云沙箱](docs/sandbox.md)。 |

## 快速启动

准备好 Git 和带 Compose 插件的 Docker。在终端运行以下命令，启动本地工作台。

```sh
git clone https://github.com/xushun007/navi-plane.git
cd navi-plane
docker compose up -d --build
```

打开 **[http://127.0.0.1:4173](http://127.0.0.1:4173)**。未配置模型时可先体验[任务流程](#第一个任务)，普通对话需要接入模型。

用 `docker compose ps` 查看服务状态。体验结束后，运行 `docker compose down` 停止服务并保留数据卷。

> [!IMPORTANT]
> 默认模式下，所有请求共享同一身份。请仅在受信任的本机环境使用，不要将端口暴露到公网。多人开发请先配置[本地认证](docs/identity.md)。

### 接入真实模型

在仓库根目录创建或编辑 `.env`，已有配置请保留。参考 [.env.example](.env.example) 填写服务地址、模型名和密钥。下面以兼容 Anthropic Messages 的服务为例。

```dotenv
MODEL_BASE_URL=https://api.deepseek.com/anthropic
MODEL_NAME=deepseek-flash
MODEL_API_KEY=
```

填入自己的密钥后，重新创建两个执行实例，让配置生效。

```sh
docker compose up -d --force-recreate agent agent-b
```

新建会话，核对输入框附近的模型名称，直接输入消息即可。发送消息会消耗模型额度。请勿提交 `.env`。更多选项见[模型配置与计价](docs/models.md)。

<details>
<summary><strong>从源码启动</strong></summary>

准备 Node.js 24+、pnpm 11.16.0 和 PostgreSQL 17。确保终端能找到 `initdb` 和 `pg_ctl`。源码模式和 Compose 默认使用相同的 Web 端口，请分开运行。

```sh
pnpm install --frozen-lockfile
sh local-db.sh
pnpm dev
```

按 Ctrl+C 停止应用。数据库仍会运行，可用 `pg_ctl -D .local/db stop` 停止。已有数据的环境请先阅读[升级与恢复](docs/workspace.md#升级与恢复)。

</details>

## 第一个任务

打开 **任务中心 → 业务任务 → 新建任务**。用一份发布说明体验从创建到验收的流程。

| 字段 | 示例 |
| --- | --- |
| 任务目标 | 为新用户撰写任务中心的发布说明 |
| 输入版本 | v1，新增定时启动和分阶段验收 |
| 预期交付物 | 一份 Markdown 发布说明 |
| 验收标准 | 涵盖两项功能，每项给出一个操作示例，全文不超过 300 字 |

1. **保存任务**。保留默认执行上下文，在「阶段、调度与验收」中可按需拆分阶段。
2. **开始执行**。填写本轮指令，例如「根据输入版本写出初稿」。启动前核对页面显示的执行目标。无模型时使用本地模拟执行，只演示流程。
3. **核对结果**。查看答复和[验证记录](docs/verification.md)，填写验收意见。需要修改时退回，最后一阶段通过后交付。

**Task** 记录业务目标和验收决定，**Session** 保存工作上下文，**Run** 记录一次执行。一个任务可以经历多次执行。同一会话里的普通对话不会自动成为任务，也不会计入任务的执行次数。

## 系统架构

```mermaid
flowchart LR
    Web["Web · assistant-ui"] <-->|HTTP / SSE| CP["Control Plane"]
    Event["外部事件"] -->|HTTP| CP
    CP <--> DB[("PostgreSQL")]
    CP --> Pool["Agent Server 实例池"]
    Pool --> Claude["Claude Agent SDK"]
    Pool --> Codex["Codex App Server"]
```

控制面先将请求写入 PostgreSQL，再分配执行实例。浏览器断线后可从已保存的事件继续读取进度。执行实例中断时，平台会保留已确认的结果，避免自动重放可能产生副作用的操作。详见[调度与恢复](docs/scheduling.md)。

## 文档

| 主题 | 入口 |
| --- | --- |
| 使用与配置 | [任务中心](docs/tasks.md) · [会话恢复](docs/context.md) · [附件限制](docs/attachments.md) · [Agent 注册](docs/agents.md) |
| 开发与集成 | [本地开发与测试](docs/development.md) · [API 与 SSE](docs/api.md) · [HTTP 事件](docs/http-events.md) · [Git 交付](docs/git-delivery.md) |
| 运行与维护 | [工作区与备份](docs/workspace.md) · [Langfuse 追踪](docs/langfuse.md) · [排空与重启](docs/draining.md) |
| 项目设计 | [架构与模块](docs/README.md) · [架构决策](loop/ADR.md) · [可靠性经验](loop/LESSIONS.md) |
