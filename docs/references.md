# 对话交互与执行参考

[文档导航](README.md) · [会话恢复](context.md) · [执行超时](models.md#执行超时)

本机在仓库同级的 `navi-plane-references/` 保留以下 GitHub 源码快照和原始归档。目录名使用仓库名和完整提交号。源码不随项目分发，不作为构建依赖。引用前检查对应目录的 LICENSE 和文件级许可。

## assistant-ui/assistant-ui

[源码入口](https://github.com/assistant-ui/assistant-ui/blob/0a8963776303d310b7af01ccfbfca4c60330b0b4/packages/core/src/runtimes/external-store/external-store-adapter.ts) · `0a8963776303` · MIT

核对外部状态到消息的映射。新消息、重新生成、恢复和取消分别定义回调。只有底层真正支持续跑时才暴露原任务恢复入口。

## vercel/ai

[源码入口](https://github.com/vercel/ai/blob/f4c3032cce263d949347549d5e4d0404d63e91c5/packages/ai/src/generate-text/stream-text.ts) · `f4c3032cce26` · Apache-2.0

对照流式执行的总时限、步骤时限和分块超时。Navi Plane 在控制面区分空闲和总时限，浏览器重连不会刷新执行时限。

## open-webui/open-webui

[源码入口](https://github.com/open-webui/open-webui/blob/8f8ff29b4c6e869049ccc915b2d73ab5ff3f03d4/src/lib/components/chat/Chat.svelte) · `8f8ff29b4c6e` · Open WebUI License

对照停止、重新生成与继续回复的入口和消息归属。Navi Plane 将用户发送的“继续”作为新 Run，保留原 Run 的终态。

## vercel/chatbot

[源码入口](https://github.com/vercel/chatbot/blob/a8989b522fa3672a2ae52f053105e40993b36ca1/components/chat/artifact.tsx) · `a8989b522fa3` · Apache-2.0

将对话、产物内容与产物操作分开。Navi Plane 从持久化的输出文件打开预览，下载始终保留原始文件。

## LibreChat-AI/LibreChat

[源码入口](https://github.com/LibreChat-AI/LibreChat/blob/f445c04b73675af84b80c66b4fa9c62a919620a8/packages/chat/src/core/resumable/messages.ts) · `f445c04b7367` · MIT

恢复时区分会话与消息身份。对话操作按具体 Run 核对，避免恢复到另一个标签页刚生成的新回复。

## OpenHands/OpenHands

[源码入口](https://github.com/OpenHands/OpenHands/blob/c7815b7b0e35dc63bbd06a5812d14b1ff29e4a3b/src/hooks/query/use-workspace-session.ts) · `c7815b7b0e35` · MIT

检查工作区文件访问和会话关联方式。Navi Plane 的文件读取仍由控制面按用户、租户和会话校验。

## OpenHands/software-agent-sdk

[源码入口](https://github.com/OpenHands/software-agent-sdk/blob/124beb3f214c2f249559138079352b855e1ee330/openhands-sdk/openhands/sdk/workspace/base.py) · `124beb3f214c` · MIT

执行服务和工作区抽象在这个独立仓库中。关注各次执行的目录生命周期、文件边界与清理责任。

## anomalyco/opencode

[源码入口](https://github.com/anomalyco/opencode/blob/8d3fd1b49fa0bb8104e7e36d9cb8fdb79dac12dc/packages/core/src/session/compaction.ts) · `8d3fd1b49fa0` · MIT

参考历史裁剪顺序与压缩预算。Navi Plane 单独限制恢复文本的字节数，保留首轮和最近的问题，并展示 SDK 实际报告的压缩数据。

## 本项目的验收方式

- 分别测试用户主动停止、网络重连、Agent 进程丢失和执行超时。刷新网页应能看到已提交输出和真实终态。
- 用本地 Messages 服务核对 SDK 的请求正文，确认历史补充仅出现一次。
- 在模拟时钟下验证长时间有效输出不会触发空闲超时，显式总预算和手动取消仍然生效。

## 本地浅克隆

以下目录位于同级 `navi-plane-references/`，使用 `git clone --depth 1` 获取。运行时依赖由 pnpm 锁文件管理。

| 仓库 | 提交 | 用途 |
| --- | --- | --- |
| [vercel-labs/just-bash](https://github.com/vercel-labs/just-bash) | `d24d395cb311` | 集成内存 Bash、命令选择和执行预算 |
| [anthropic-experimental/sandbox-runtime](https://github.com/anthropic-experimental/sandbox-runtime) | `47408b199409` | 核对系统命令的文件与网络权限边界 |
| [codesandbox/sandpack](https://github.com/codesandbox/sandpack) | `7d60a4334980` | 集成编辑器，核对打包器与客户端生命周期 |
| [vercel/chatbot](https://github.com/vercel/chatbot) | `a8989b522fa3` | 参考对话分栏、文档版本与编辑状态 |
