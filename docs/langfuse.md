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

发送一条消息后，在 Langfuse 的 Sessions 中按页面地址 `#` 后的 UUID 查找会话。每轮执行对应一条 `navi.run`，通过 `metadata.runId` 关联控制面。离线演示会标记为 demo。模型模式每轮 SDK 调用聚合为一条 generation，包含首段正文时间、SDK 返回的 Token 和缓存用量。工具步骤单独记录耗时和状态。配置 [MODEL_PRICING](models.md#费用估算) 后，费用估算随币种写入元数据，仅美元估算写入 `costDetails`。

## 内容采集

默认关闭内容采集。设置 `LANGFUSE_CAPTURE_CONTENT=true` 并重启 Agent Server 后，新请求会发送用户输入、回复正文和模型公开返回的思考文本。思考文本按顺序合并到 Generation 的 `metadata.thinking`，仅在收到内容时写入。上述文本可能引用附件内容。追踪不直接采集附件、文件名、签名或工具参数。

## 排查缺失的记录

- 找不到会话时，先检查项目地址和密钥是否属于同一项目，再确认两个实例都已重启。配置生效后发送一条新消息。
- 在网页的「执行详情」中复制 Run ID 和 Runtime ID，分别对照追踪元数据的 `runId` 和 `runtimeId`。
- 找不到思考文本时，检查内容采集开关和网页中的思考区。模型未返回公开思考文本时，追踪中没有该字段。
