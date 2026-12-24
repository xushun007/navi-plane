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

## 本项目的验收方式

- 分别测试用户主动停止、网络重连、Agent 进程丢失和执行超时。刷新网页应能看到已提交输出和真实终态。
- 用本地 Messages 服务核对 SDK 的请求正文，确认历史补充仅出现一次。
- 在模拟时钟下验证长时间有效输出不会触发空闲超时，显式总预算和手动取消仍然生效。
