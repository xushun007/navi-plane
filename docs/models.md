# 模型接入与费用

[项目首页](../README.md) · [文档导航](README.md)

在项目根目录创建 `.env`，可参考 [.env.example](../.env.example)。仅 Agent Server 读取以下三项。示例使用 [DeepSeek 的 Anthropic Messages 兼容接口](https://api-docs.deepseek.com/zh-cn/guides/anthropic_api/)。

```dotenv
MODEL_BASE_URL=https://api.deepseek.com/anthropic
MODEL_NAME=deepseek-flash
MODEL_API_KEY=
```

## 在网页中验证

1. 填入密钥。源码模式直接刷新页面。Compose 模式先运行 `docker compose up -d --force-recreate agent agent-b`。
2. 新建会话，在输入框左下角选择模型。默认的「演示 Agent」不会调用模型，切换后发送消息会消耗提供商额度。
3. 发送「记住数字 731，只回复好」。收到回复后刷新同一会话，发送「刚才的数字是多少？」验证上下文续接。

## 更换提供商或密钥

- 其他提供商需支持 Anthropic Messages 流式协议。填写基础地址，SDK 会追加 `/v1/messages`。远程地址必须使用 HTTPS。直连 Anthropic 可填写 `https://api.anthropic.com` 和账户可用的模型 ID。
- 本地进程每次读取模型配置。进程环境中设置了上述三项中的任意一项时，这三个值必须一起通过环境提供。
- Agent Server 将密钥传给 SDK 子进程，不返回浏览器。不要把密钥放进消息、前端变量或版本库。会话绑定模型名及地址指纹。可轮换密钥，切换地址或模型后需新建会话。配置完整仅代表可选择，首次请求才会验证服务端授权。
- SDK 使用独立目录 `apps/agent-server/.local/sessions/<sessionId>`。Compose 使用 `sdkdata` 卷。续接依赖 SDK 本地记录和 PostgreSQL 映射，备份或迁移时要一起保留。SDK 从上一轮成功的记录分叉，只有成功时才在同一事务中更新映射和 Run 状态。

## 费用估算

在与模型配置相同的来源中设置 `MODEL_PRICING`。以下数字仅用于演示配置格式，请替换为实际每百万 Token 单价。

```dotenv
MODEL_PRICING='{"currency":"CNY","input":1,"output":2,"read":0.1,"write":1}'
```

`currency` 支持 CNY 或 USD。`input` 和 `output` 为输入和输出单价，`read` 和 `write` 为缓存读取和写入单价。发生缓存用量但缺少对应单价时，页面仅显示用量。配置无效时不估价，最终以提供商账单为准。

## 工具与执行限制

SDK 只允许进程内的 `save_file` 工具，关闭内置工具与外部 MCP，每次请求最多 6 个 SDK 回合。单轮上限为 180 秒和 128000 个输出字符。显式停止会中止内部 HTTP 请求并通知 SDK，已经产生的模型用量可能仍会计费。参见 [文件处理](chat.md#附件和文件下载) 和 [SDK 数据备份](development.md#数据与备份)。
