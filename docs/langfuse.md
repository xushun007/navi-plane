# Langfuse 追踪

[项目首页](../README.md) · [文档导航](README.md)

## 配置项目

在根目录 `.env` 填入同一 Langfuse 项目的三个连接参数。使用项目所在区域或自托管实例的根地址，远程使用 HTTPS，本机支持 HTTP。也可通过 Agent Server 进程环境提供整组配置。

```dotenv
LANGFUSE_BASE_URL=
LANGFUSE_PUBLIC_KEY=
LANGFUSE_SECRET_KEY=
LANGFUSE_CAPTURE_CONTENT=false
```

本地按原启动方式重启 `pnpm dev` 或 `pnpm dev:pool`。Compose 执行 `docker compose up -d --force-recreate agent agent-b`。未配置时关闭追踪。Agent Server 启动时读取配置，使用 Langfuse SDK 和 OpenTelemetry 异步批量导出。导出失败时对话可以继续，缺失的追踪不会从数据库补发。

## 定位一次对话

发送一条消息后，在 Langfuse 的 Sessions 中按页面地址 `#` 后的 UUID 查找会话。每轮执行对应一条 `navi.run`，通过 `metadata.runId` 关联控制面。离线演示会标记为 demo。每次模型消息流对应一条 generation，按 call 编号记录首段正文时间、Token 和缓存用量。一次工具调用可能触发下一次模型调用。网页和数据库使用 SDK 最终汇总的整轮用量，避免重复计费。工具步骤单独记录耗时和状态。配置 [MODEL_PRICING](models.md#费用估算) 后，费用估算随币种写入元数据，仅美元估算写入 `costDetails`。

在网页的「执行详情」点击「在 Langfuse 中查看」打开最新一轮追踪。浏览器需要有该项目的访问权限。控制面保存 Trace ID 和项目指纹，点击时由同项目的在线实例生成链接。更换项目后不会将旧记录引向新项目。历史 Run 未记录 Trace ID 时仍可通过 Session ID 检索。导出是异步的，刚生成的链接可能需要稍后刷新。

## 关联服务日志

控制面和 Agent Server 将 JSON 日志写到标准输出。按 `runId` 过滤，核对 `sessionId`、`runtimeId` 和 `traceId`。分配实例、开始追踪之前的日志只包含当时已知的字段。设置进程环境变量 `LOG_LEVEL` 可选择 debug、info（默认）、warn、error 或 silent。服务日志仅记录错误类别和允许的诊断码，内容采集开关只影响 Langfuse。

### 区分响应慢与调用失败

即使没有启用 Langfuse，也可按同一 runId 查看 Agent Server 的 agent.completed、agent.failed 或 agent.interrupted 日志。elapsedMs 从 Agent 开始处理本轮算起，不含控制面排队。firstTextMs 是首次收到正文片段时的耗时，包含准备工作和此前的工具调用。思考、工具进展和心跳均不算正文，没有正文时省略该字段。

模型调用失败时，对照 agent.failed 和 run.failed 的 reason，以及 Langfuse 中 navi.run 的状态消息。若模型提供了可识别的错误分类，三处使用相同的诊断码。

| 诊断码 | 先检查 |
| --- | --- |
| `model_auth` | 密钥、项目与模型授权 |
| `model_billing` | 余额与计费状态 |
| `model_rate_limit` | 请求频率与并发额度 |
| `model_unavailable` | 模型服务与网关可用性 |
| `model_request` | 模型支持的参数及输入限制 |

无法细分时保留 `model`，不从错误正文猜测原因。控制面超时、取消和传输中断可能与 Agent 观察到的结果不同，最终状态以控制面记录为准。诊断码不触发自动重试。

## 内容采集

默认关闭内容采集。设置 `LANGFUSE_CAPTURE_CONTENT=true` 并重启 Agent Server 后，新请求会发送用户输入、回复正文和模型公开返回的思考文本。思考文本按顺序合并到 Generation 的 `metadata.thinking`，仅在收到内容时写入。上述文本可能引用附件内容。追踪不直接采集附件、文件名、签名或工具参数。

## 排查缺失的记录

- 找不到会话时，先检查项目地址和密钥是否属于同一项目，再确认两个实例都已重启。配置生效后发送一条新消息。
- 在网页的「执行详情」中复制 Run ID 和 Runtime ID，分别对照追踪元数据的 `runId` 和 `runtimeId`。
- 找不到思考文本时，检查内容采集开关和网页中的思考区。模型未返回公开思考文本时，追踪中没有该字段。
