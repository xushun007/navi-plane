<h1 align="center">
  <img src="docs/assets/navi-plane.svg" width="100%" alt="NaviPlane">
</h1>

<p align="center">
  <strong>NaviPlane 是一个开源的云端 AI 智能体平台。</strong>
</p>

<p align="center">
  <a href="docs/quickstart.md">快速上手</a> ·
  <a href="docs/models.md">接入模型</a> ·
  <a href="docs/tasks.md">任务中心</a> ·
  <a href="docs/production.md">内部部署</a> ·
  <a href="docs/README.md">全部文档</a>
</p>

## 本地体验

安装 Git 和带 Compose 插件的 Docker，运行以下命令。

```sh
git clone https://github.com/xushun007/navi-plane.git
cd navi-plane
docker compose up -d --build
```

打开 [NaviPlane](http://127.0.0.1:4173)。没有模型密钥也可以[体验第一个任务](docs/quickstart.md#第一个任务)。要开始 AI 对话，请先[接入模型](docs/models.md)。

默认使用单人模式，仅限受信任的本机环境。多人使用前请阅读[部署指南](docs/production.md)。

## 了解更多

[对话与附件](docs/chat.md) · [云端工作区](docs/workspace.md#云端-workspace) · [智能体配置](docs/agents.md) · [系统架构](docs/architecture.md) · [本地开发](docs/development.md)
