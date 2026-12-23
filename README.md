# Navi Plane

基于 Claude Agent SDK 和 assistant-ui 的 Agent 运行平台，支持多轮对话、文件处理、多实例调度和断线续传。

## 快速启动

在仓库根目录运行 Docker Compose。离线演示无需模型密钥。

```sh
docker compose up --build
```

打开 [Navi Plane](http://127.0.0.1:4173)，点击「计算 24 × 7」。看到 `24 × 7 = 168` 即可开始使用。

当前版本面向受信任的单用户本地环境，尚未提供用户鉴权。

## 文档

- [本地开发与测试](docs/development.md) · [对话与附件](docs/chat.md)
- [模型接入与费用](docs/models.md) · [Langfuse 追踪](docs/langfuse.md)
- [架构与模块](docs/README.md) · [多实例调度](docs/scheduling.md) · [API 与 SSE](docs/api.md)
