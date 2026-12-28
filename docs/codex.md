# Codex App Server

[Agent 注册](agents.md) · [模型网关](model-gateway.md) · [会话工作区](workspace.md)

在新会话的 Agent 选择器中选 **Codex**。默认助手和已有 Claude 会话继续使用原绑定。Codex 以独立 Agent 注册，保留 ID `codex`，启用后请避免在 `NAVI_AGENTS` 重复使用该 ID。

## 配置 Agent Server

安装 `npm install -g @openai/codex@0.180.0`，或在 Agent Server 进程环境设置 `NAVI_CODEX_BIN` 指向该版本的可执行文件。启动时检查版本，使用 [App Server](https://developers.openai.com/codex/app-server/) 的 stdio 接口，不开放 Codex 网络监听。隔离工具接口仍处于实验阶段。

以下三项填入 Agent Server 环境或项目根目录的 `.env`，配置后重启相应节点。三项留空即关闭。使用进程环境管理模型时请把整组连接信息放入同一个来源。客户端不会收到地址和密钥。

```dotenv
NAVI_CODEX_MODEL=navi-codex
NAVI_CODEX_BASE_URL=http://127.0.0.1:4000/v1
NAVI_CODEX_API_KEY=<本机网关访问密钥>
```

- 直连支持 Responses 的提供商时，替换模型名、以 `/v1` 结尾的 HTTPS 基础地址及对应 API Key。仅回环地址允许 HTTP。请勿把 Anthropic Messages 地址直接填到此处。
- 可选 `NAVI_CODEX_EFFORT` 支持 low、medium、high、xhigh，按上游能力设置。模型、端点和推理强度参与目标版本计算。更换端点时为旧会话保留原节点。密钥可以单独轮换。
- 可选 `NAVI_CODEX_PRICING` 使用与 [MODEL_PRICING](models.md) 相同的格式。未配置时仅记录用量。
- Docker Compose 部署可在构建时设置 `NAVI_INSTALL_CODEX=true` 并重新构建 agent 与 agent-b。容器的 127.0.0.1 仅指向容器本身。使用容器可达的 HTTPS 网关，Compose 不会自动部署 LiteLLM。

## 通过 LiteLLM 使用现有 Anthropic 兼容模型

[Codex 的模型接口](https://developers.openai.com/codex/config-reference/)使用 Responses。此次实测 agentgateway 1.8.1 的原生 Anthropic 后端拒绝该转换。采用独立的 [LiteLLM Responses 端点](https://docs.litellm.ai/docs/response_api)，让网关转换工具和流式事件。直接使用 Responses 上游时可以省掉这一层。

在受信任的本机为代理单独提供以下环境，示例使用本次验证的 OpenCode 上游。用随机生成、以 `sk-` 开头的独立网关密钥填入 `NAVI_LITELLM_MASTER_KEY`，本机验证时 Agent Server 的 `NAVI_CODEX_API_KEY` 使用相同值。网关管理密钥仅适合隔离测试，正式部署需给 Agent 单独签发受限调用密钥。上游密钥只提供给代理。

```dotenv
NAVI_LITELLM_MODEL=anthropic/deepseek-v4.1-flash
NAVI_LITELLM_BASE_URL=https://opencode.ai/inference/anthropic
NAVI_LITELLM_API_KEY=<上游提供商密钥>
NAVI_LITELLM_MASTER_KEY=<本机网关访问密钥>
LITELLM_LOCAL_MODEL_COST_MAP=True
LITELLM_TELEMETRY=False
```

例如将以上代理变量放入权限为 0600 的 `.local/litellm.env`。在仓库根目录启动独立进程。

```sh
uv venv .local/lite --python 3.12
uv pip install --python .local/lite/bin/python 'litellm[proxy]==1.115.1'
uv run --no-project --python .local/lite/bin/python --env-file .local/litellm.env .local/lite/bin/litellm --config deploy/codex/litellm.yaml --host 127.0.0.1 --port 4000
```

[网关配置](../deploy/codex/litellm.yaml)使用别名 navi-codex，关闭配置层的自动重试。LiteLLM 会丢弃上游不支持的参数，本次观察到 prompt_cache_key 被丢弃。切换模型后需要重新验证工具、缓存和推理强度。凭据和请求正文都不应写入调试日志。

## 能力与边界

- 每次 Run 使用私有 HOME、CODEX_HOME 和临时线程，检查服务端确认 `isolatedDynamicTools` 后才发送用户输入。仅传递必要的进程环境，不继承登录态、宿主工具、插件、MCP 或 Shell。
- 同一 Session 复用平台工作区快照和 PostgreSQL 历史。历史最多选取首轮和近期共 16 轮，受 48 KiB 补充历史预算和数据库回答预览长度限制。界面上报实际恢复数量与截断情况。临时线程不保存 Codex 原生 rollout。历史附件不会被自动重发。
- 支持输入附件、文本增量、思考状态、任务计划事件映射、执行中追加指令和停止。追加时绑定活动 turnId，收到匹配的用户消息完成事件后才标记已应用。停止后不发布候选成果。
- 普通任务仅提供 save_file。选中项目时改为 list_files、read_file、edit_file，复用平台草稿和用户审核。暂未开放 Bash、云沙箱、个人 Skill、外部 MCP 和原生审批。不能在同一会话跨 Harness 切换。
- Langfuse 按 Run 记录 codex-app-server 观察和工具步骤。终态用量取临时线程累计值，缓存读取从输入中扣除再单列。执行中追加指令可能产生额外上游请求，用量与账单需分别核对。

## 验证

`LITELLM_BIN="$PWD/.local/lite/bin/litellm" pnpm test:codex` 启动真实 Codex 和本机 LiteLLM，使用独立的模拟 Messages 上游及临时密钥，覆盖流式工具调用、权限范围、追加指令、历史恢复和取消，不消耗模型额度。

2026-12-28 在隔离工作区通过 OpenCode 的 deepseek-v4.1-flash 进行了一次真实调用。可用以下任务复验，调用会产生费用。

> 使用 save_file 创建 code.txt，文件内容只有 NAVI42。完成后仅回复 OK。

检查工具成功、下载内容、最终文本及 Token 用量。第二轮可让它复述上一轮的标记，核对上下文来源。
