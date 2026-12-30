# Codex App Server

[文档导航](README.md) · [Agent 注册](agents.md) · [模型网关](model-gateway.md) · [会话工作区](workspace.md)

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

## 跨运行时的工作台

在配置了 Codex 的节点上，将以下条目加入现有 `NAVI_AGENTS` 数组。示例需要已安装的 `review-guide` 和在 [MCP 策略](capabilities.md) 中配置的 `checked` 服务。未绑定的技能和工具不会传入模型。

```json
{
  "id": "runtime-workspace",
  "name": "智能工作台",
  "harness": "codex",
  "model": "navi-codex",
  "instructions": "根据用户目标执行任务，依据真实工具结果回答。",
  "tools": ["bash", "save_file"],
  "skills": ["review-guide"],
  "mcp": ["checked"]
}
```

在另一个节点使用相同 ID、工具和扩展，修改 `harness` 为 `claude` 并填写该服务的模型名。新建会话选择「智能工作台 → 高级设置」即可选择执行引擎。每个节点内同一 ID 只能注册一次。启用云沙箱的节点会将 Bash 绑定到云端 Linux，普通节点使用 just-bash。同时注册两类节点后，可在高级设置里选择运行环境。已有会话固定在原绑定。

- Bash 复用平台的命令策略、检查点、变更记录与 Session 级云资源。不会调用 Codex 宿主 Shell。云端首次执行命令时才创建或连接实例。
- 外部 MCP 的连接和单次授权由平台管理。Codex 直接收到授权范围内的动态工具定义，使用 `ext__` 别名避开原生保留前缀，审批与审计仍使用服务名和工具名。Claude 可按配置使用 ToolSearch。
- 两个运行时都支持显式 `/review-guide`、模型按需加载和禁用指定版本。命名 Agent 只使用管理员绑定的 Skills。个人技能包仍限通用助手。
- 完成时的首段正文耗时从执行实例分配后计起，包含工具调用与审批等待。上游合并推理事件时，界面不会将近零的事件间隔展示成精确思考耗时。

## 能力与边界

- 每次 Run 使用私有 HOME、CODEX_HOME 和临时线程，检查服务端确认 `isolatedDynamicTools` 后才发送用户输入。仅传递必要的进程环境，不继承登录态、宿主工具、插件、MCP 或 Shell。
- 同一 Session 复用平台工作区快照和 PostgreSQL 历史。通过 `thread/inject_items` 按时间顺序注入用户消息及成功答复，收到确认后才发送当前消息。中断轮只带入原问题、状态、已生效的追加指令及可用计划，禁止注入未确认的答复和原始工具调用。历史最多选取首轮和近期共 16 轮，受 48 KiB 补充历史预算和数据库回答预览长度限制。界面上报实际恢复数量与截断情况。临时线程不保存 Codex 原生 rollout。历史附件不会被自动重发。
- 运行中根据 App Server 事件展示模型处理、上下文压缩及本轮收尾。工具执行、审批与断线状态优先。支持输入附件、文本增量、思考状态、任务计划事件映射、执行中追加指令和停止。追加时绑定活动 turnId，收到匹配的用户消息完成事件后才标记已应用。停止后不发布候选成果。
- 内置 Codex 保留原文件权限，仅提供 save_file。选中项目时改为 list_files、read_file、edit_file，复用平台草稿和用户审核。原生审批请求默认拒绝。不能在同一会话跨 Harness 切换。
- Langfuse 按 Run 记录 codex-app-server 观察和工具步骤。运行中和结束后使用 App Server 报告的本线程累计值，按最新快照覆盖，缓存读取从输入中扣除再单列。推理 Token 已计入输出，不重复累加。缺少请求次数时只展示累计量。执行详情中的上下文窗口由 App Server 报告，网关后的实际模型限制可能不同。执行中追加指令可能产生额外上游请求，用量与账单需分别核对。

### 原生线程限制

Codex CLI 0.180.0 要求 `isolatedDynamicTools` 使用新建临时线程。实测 `thread/start` 搭配 `ephemeral: false` 返回 JSON-RPC -32600。继续使用隔离线程，禁止为复用历史开放宿主工具。恢复来源显示为数据库，历史窗口之外的内容不会自动恢复。请先升级控制面和 Web，再升级执行节点，以兼容新的状态和用量字段。

## 验证

`LITELLM_BIN="$PWD/.local/lite/bin/litellm" pnpm test:codex` 启动真实 Codex 和本机 LiteLLM，使用独立的模拟 Messages 上游及临时密钥，覆盖流式工具调用、权限范围、追加指令、历史恢复和取消，不消耗模型额度。

2026-12-28 在隔离工作区通过 OpenCode 的 deepseek-v4.1-flash 进行了一次真实调用。可用以下任务复验，调用会产生费用。

> 使用 save_file 创建 code.txt，文件内容只有 NAVI42。完成后仅回复 OK。

检查工具成功、下载内容、最终文本及 Token 用量。第二轮可让它复述上一轮的标记，核对上下文来源。

### 为何已生成文件，工作区仍为空

`save_file(name, content)` 直接暂存交付文件，成功结束后在回复里预览与下载。它不会将内容写入 `/work`，也不会启动云实例。会话存在快照并不代表快照里有文件。已有产物可在工作区[按需导入](workspace.md#按需导入)。需要后续通过 Bash 继续开发时，可以明确要求两步操作。

> 请用 Bash 在 /work/index.html 中创建页面，检查文件后用 save_file 的 sourcePath 发布同一份文件。保留工作区源码供下一轮修改。

### 真实云沙箱验收

配置上述智能工作台、Codex 云端节点和本地 Web 服务后，运行以下显式付费测试。默认跳过，禁止自动重试。测试创建独立会话，写入随机标记，核对工作区文件，刷新页面并在第二轮验证实例 ID 和 Bash 标准输出。结束后销毁测试实例，保留会话记录。若进程被中断，请按测试输出的会话 ID 检查资源状态。

```sh
NAVI_LIVE_CLOUD_WORKSPACE=1 pnpm exec playwright test tests/live/cloud-workspace.spec.ts
```
