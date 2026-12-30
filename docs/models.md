# 模型接入与费用

[项目首页](../README.md) · [文档导航](README.md) · [网关评估与验收](model-gateway.md) · [Codex App Server](codex.md)

本地开发或使用 Compose 时，在项目根目录创建或编辑 `.env`，参考 [.env.example](../.env.example)。以下参数由 Agent Server 读取。示例使用 [DeepSeek 的 Anthropic Messages 兼容接口](https://api-docs.deepseek.com/zh-cn/guides/anthropic_api/)。

```dotenv
MODEL_BASE_URL=https://api.deepseek.com/anthropic
MODEL_NAME=deepseek-flash
MODEL_REASONING_EFFORT=low
MODEL_API_KEY=
```

使用 Claude Agent SDK 连接 HTTPS 模型服务时，Agent Server 按主机进程的 `HTTPS_PROXY` 和 `NO_PROXY` 选择代理，小写变量优先。只向 SDK 子进程传入选中的 HTTPS 代理，不传入沙箱。修改后重启 Agent Server。

[生产部署](production.md)由进程管理器向 Agent Server 注入配置，不从仓库根目录读取模型密钥。请勿提交 `.env` 或分享含密钥的配置输出。

## 控制推理强度

`MODEL_REASONING_EFFORT` 对默认模型和自定义 Agent 生效，可选 `low`、`medium`、`high`、`xhigh` 或 `max`，留空沿用 SDK 默认行为。首次部署此功能需重启 Agent Server。之后本地源码模式按新任务加载配置，已开始的任务沿用原值。切换强度不改变会话归属。实际支持范围取决于模型。

[DeepSeek 推理模式](https://api-docs.deepseek.com/guides/thinking_mode)将 `medium` 映射为 `high`。要减少思考同时保留推理，使用 `low`。[Anthropic 兼容接口](https://api-docs.deepseek.com/guides/anthropic_api)忽略 `thinking.budget_tokens`。推理强度无法保证固定耗时或 Token 上限，平台不会据此缩减正文和工具参数的输出预算。

## 在网页中验证

1. 填入密钥。源码模式直接刷新页面。Compose 模式先运行 `docker compose up -d --force-recreate agent agent-b`。
2. 新建会话，点击助手名称，展开「高级设置」选择模型并应用。只有一个模型时无需选择。发送消息会消耗提供商额度。
3. 发送「记住数字 731，只回复好」。收到回复后刷新同一会话，发送「刚才的数字是多少？」验证上下文续接。

## 更换提供商或密钥

- 其他提供商需支持 Anthropic Messages 流式协议。填写基础地址，SDK 会追加 `/v1/messages`。远程地址必须使用 HTTPS。直连 Anthropic 可填写 `https://api.anthropic.com` 和账户可用的模型 ID。
- 本地进程每次读取模型配置。进程环境中设置了模型名称、地址、密钥中的任意一项时，这三个值必须一起通过环境提供。
- Agent Server 将密钥传给 SDK 子进程，不返回浏览器。不要把密钥放进消息、前端变量或版本库。会话绑定模型名及地址指纹。可轮换密钥，切换地址或模型后需新建会话。配置完整仅代表可选择，首次请求才会验证服务端授权。
- SDK 使用独立目录 `apps/agent-server/.local/sessions/<sessionId>`。Compose 使用 `sdkdata` 卷。续接依赖 SDK 本地记录和 PostgreSQL 映射，备份或迁移时要一起保留。SDK 从上一轮成功的记录分叉，只有成功时才在同一事务中更新映射和 Run 状态。

## 费用估算

在与模型配置相同的来源中设置 `MODEL_PRICING`。格式错误时，每个 Agent 进程只记录一次脱敏告警，仍统计 Token，费用留空。以下数字仅用于演示配置格式，请替换为实际每百万 Token 单价。

```dotenv
MODEL_PRICING='{"currency":"CNY","input":1,"output":2,"read":0.1,"write":1}'
```

`currency` 支持 CNY 或 USD。`input` 和 `output` 为输入和输出单价，`read` 和 `write` 为缓存读取和写入单价。发生缓存用量但缺少对应单价时，页面仅显示用量。配置无效时不估价，最终以提供商账单为准。

## 工具与执行限制

SDK 只允许进程内的 `save_file` 工具，关闭内置工具与外部 MCP，每次请求最多 6 个 SDK 回合。正文和公开思考内容独立保存，不按累计字符数中断执行。内部 NDJSON 每条事件最多 15 MiB，超出时记录 `event_too_large`。模型自身的 Token 上限与文件产物大小限制仍然适用。显式停止会中止内部 HTTP 请求并通知 SDK，已经产生的模型用量可能仍会计费。参见 [文件处理](chat.md#附件和文件下载) 和 [SDK 数据备份](development.md#数据与备份)。

## 执行超时

Control Plane 在派发后、向 Agent Server 发出 HTTP 请求前开始计时，包含建连和等待首条事件的时间。收到终态后停止计时，数据库终态提交仍须通过租约校验。

| 环境变量 | 默认值（毫秒） | 触发条件 |
| --- | ---: | --- |
| `RUN_IDLE_TIMEOUT_MS` | 300000 | 5 分钟内没有处理新的有效 Agent 事件。每条通过协议校验的完整事件都会重新计时，包括思考、工具参数生成、工具步骤和正文。部分字节、租约续期和网页 SSE 心跳不会重置计时。 |
| `RUN_TOTAL_TIMEOUT_MS` | 0 | 默认关闭总时限。显式设置正值时，持续输出也不会延长总预算。 |

启用的时限须为 1 至 2147483647 的整数，先到的时限生效。源码运行时读取根目录 `.env`，进程环境变量优先。以下命令将空闲时限设为 4 分钟，总预算设为 1 小时。

```sh
RUN_IDLE_TIMEOUT_MS=240000 RUN_TOTAL_TIMEOUT_MS=3600000 pnpm dev:pool
```

Compose 可在根目录 `.env` 中设置，等待在途任务结束后运行 `docker compose up -d --no-deps --force-recreate control`。这些设置不改变[排队与租约](scheduling.md)或 [Agent Server 排空时限](draining.md)。

超时时，控制面中止请求，记录 `run.timeout`，其中 `timeout` 为 `idle` 或 `total`，`timeoutMs` 为对应的配置值，`stage` 区分连接和读取事件。仍持有有效租约的 Run 会进入 `INTERRUPTED`，`failure` 分别为 `idle_timeout` 或 `total_timeout`，保留已持久化输出，不自动重试。中止请求无法撤回已产生的费用或外部操作。

## 真实模型自动验收

仅在批准付费并确认目标地址后，在同一 shell 安全注入专用的 `MODEL_API_KEY`、`MODEL_NAME` 和 HTTPS `MODEL_BASE_URL`，运行 `NAVI_LIVE_PROVIDER=1 pnpm test:provider`。默认跳过。测试使用 Claude SDK，发出两轮合成提示，包含随机标记、工具定义和工具结果，可能产生多次计费请求。使用独立临时会话，不加载业务历史，不启用 Bash。测试结束清理本地临时目录，远端数据保留由供应商控制。

通过条件为首轮收到多个正文片段，下一轮通过 SDK 续接并调用 save_file 写出上一轮的随机标记。验收只记录日期、提交、模型名和通过情况。禁止上传凭证、完整对话或原始日志。失败后先核实费用与执行状态，禁止自动重试。

同样需要预先批准费用。运行 `NAVI_LIVE_PROVIDER=1 NAVI_LIVE_TURNS=21 pnpm test:provider` 可验证 [21 轮 SDK 续接](../tests/fixtures/provider-turns.ts)。默认仍为两轮。长模式在首尾之间插入 19 次独立提问，逐轮核对回复编号和 SDK 恢复标记。最后一轮只要求保存首轮代码，不再次提供代码。21 轮可能发出超过 21 个计费请求。该验收覆盖原生 SDK 历史，工作区迁移和上下文降级另验。
