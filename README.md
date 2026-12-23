# Navi Plane

本地对话原型，支持 Claude Agent SDK 和离线演示。打开 http://127.0.0.1:4173 ，点击「计算 24 × 7」。页面自动创建会话，分段显示 `24 × 7 = 168` 和执行耗时。可刷新、切换历史、继续发送或停止正在输出的回复。点击「执行详情」查看 Session ID、Run ID 和本轮 Runtime ID。

## 本地开发

使用 Node.js 24+、pnpm 11.16、PostgreSQL 17。需要在 PATH 中提供 initdb 和 pg_ctl。

```sh
pnpm install --frozen-lockfile
sh local-db.sh
pnpm dev
```

开发数据库位于 .local/db，仅监听本机 55437，使用 trust 认证。只适合受信任的单用户开发机。按 Ctrl+C 结束应用，运行 `pg_ctl -D .local/db stop` 停止数据库。也可跳过脚本，导出 DATABASE_URL 指向独立的空测试库。不要使用业务库，控制面启动会初始化表并协调待执行和租约过期的任务。

也可单独使用 `docker compose up --build`，访问相同地址。Compose 使用独立数据卷，默认值见 .env.example。两种方式不能同时占用同一 Web 端口。

## 多实例调度

本地用 `pnpm dev:pool` 同时启动 Web、控制面和两个 Agent Server（4312、4313）。`pnpm dev` 仍启动单实例。Compose 默认运行 agent、agent-b 两个实例，共享 sdkdata 卷。升级时先停止旧进程，将控制面和 Agent Server 一起更新。

- 固定注册表由控制面进程环境 `AGENT_URLS` 提供，格式为逗号分隔的 HTTP(S) 源地址。未设置时回退到 `AGENT_URL` 或本机 4312。所有服务使用相同的 AGENT_TOKEN。每台 Agent Server 的 AGENT_CAPACITY 默认为 4，范围为 1 到 64。多实例须共享同一绝对路径下的 SDK 数据目录及相同模型配置。
- 控制面在派发和查询时并行探测各节点，超时 1.5 秒。只向健康且模型指纹匹配的节点派发。PostgreSQL 事务内按已派发数与节点报告的活跃数中较大者计算占用率，优先选择占用率最低的节点，同负载时轮转。
- 满载时任务留在队列。没有匹配的健康节点时约每秒重试，提交满 180 秒后仍无可用节点则失败。获得派发许可后失联的任务进入 INTERRUPTED，不自动重发。下一轮可由其他节点从最近成功的 SDK 记录继续。
- 访问 [实例状态](http://127.0.0.1:4173/v1/runtimes) 查看每个槽位的健康状态、Runtime ID、活跃数和容量。Runtime ID 标识一次 Agent Server 进程生命周期，重启后变化。已派发的 Run 在执行详情和 Langfuse 元数据中均包含该 ID。

## 接入模型

在项目根目录创建 .env，可参考 .env.example。仅 Agent Server 读取以下三项。示例使用 [DeepSeek 的 Anthropic Messages 兼容接口](https://api-docs.deepseek.com/zh-cn/guides/anthropic_api/)。

```dotenv
MODEL_BASE_URL=https://api.deepseek.com/anthropic
MODEL_NAME=deepseek-flash
MODEL_API_KEY=
```

填入密钥后刷新页面，在新会话输入框左下角选择模型。默认的「演示 Agent」不会调用模型。选择模型发送消息会消耗提供商的 API 额度。检查续接时可先发送「记住数字 731，只回复好」，再刷新并发送「刚才的数字是多少？」。

- 其他提供商需支持 Anthropic Messages 流式协议。填写基础地址，SDK 会追加 /v1/messages。远程地址必须使用 HTTPS。直连 Anthropic 可填写 https://api.anthropic.com 和账户可用的模型 ID。
- 本地进程每次读取模型配置。进程环境中设置了任意一个 MODEL_ 变量时，这三个值必须一起通过环境提供。Compose 修改 .env 后执行 `docker compose up -d --force-recreate agent agent-b`。
- 密钥仅传给 SDK 子进程，不返回浏览器。会话绑定模型名及地址指纹。可轮换密钥，切换地址或模型后需新建会话。配置完整仅代表可选择，首次请求才会验证服务端授权。
- SDK 使用独立目录 apps/agent-server/.local/sessions/<sessionId>。Compose 使用 sdkdata 卷。续接依赖 SDK 本地记录和 PostgreSQL 映射，备份或迁移时要一起保留。SDK 从上一轮成功的记录分叉，只有成功时才在同一事务中更新映射和 Run 状态。

## Langfuse 追踪

在根目录 `.env` 填入同一 Langfuse 项目的三个连接参数。使用项目所在区域或自托管实例的根地址，远程使用 HTTPS，本机支持 HTTP。也可通过 Agent Server 进程环境提供整组配置。

```dotenv
LANGFUSE_BASE_URL=
LANGFUSE_PUBLIC_KEY=
LANGFUSE_SECRET_KEY=
LANGFUSE_CAPTURE_CONTENT=false
```

重启 `pnpm dev` 或运行 `docker compose up -d --build`。未配置时关闭追踪。Agent Server 启动时读取配置，使用 Langfuse SDK 和 OpenTelemetry 异步批量导出。导出失败时对话可以继续，缺失的追踪不会从数据库补发。

发送一条消息后，在 Langfuse 的 Sessions 中按页面地址 # 后的 UUID 查找会话。每轮执行对应一条 `navi.run`，通过 metadata.runId 关联控制面。离线演示会标记为 demo。模型模式每轮 SDK 调用聚合为一条 generation，包含首段正文时间、SDK 返回的 Token 和缓存用量。工具步骤单独记录耗时和状态。配置 MODEL_PRICING 后，费用估算随币种写入元数据，仅美元估算写入 costDetails。

默认关闭内容采集。设置 `LANGFUSE_CAPTURE_CONTENT=true` 并重启 Agent Server 后，新请求会发送用户输入、回复正文和模型公开返回的思考文本。思考文本按顺序合并到 Generation 的 `metadata.thinking`，仅在收到内容时写入。上述文本可能引用附件内容。追踪不直接采集附件、文件名、签名或工具参数。

## 阅读与交互

- 侧栏按标题搜索会话。桌面端 Enter 发送，Shift + Enter 换行。生成期间可停止，向上阅读后可点击箭头回到最新消息。
- assistant-ui 将正文和模型返回的可展示思考文本分为 text 和 reasoning 两个消息部分。思考时自动展开，结束后收起，点击可回看。只有收到思考块才有思考状态。时长来自 SDK 的块开始和结束事件，不包含发起请求到首个事件的时间。
- PostgreSQL 的 runs.thinking 保存提供商通过 thinking_delta 输出的文本和耗时。未返回的内容、签名、隐藏块和工具内部信息不会进入该字段。旧记录缺少这些事件时，页面不会根据总耗时推测思考时长。
- 正文支持多行 Markdown、列表、表格、引用和代码块。禁用原始 HTML 和自动加载远程图片。复制回复仅包含答案，代码块可以单独复制。

## 消息操作与用量

回复底栏支持复制、导出 Markdown 和本地反馈。再次点击相同反馈可撤销。点击 Token 数查看本轮 SDK 主对话的输入、输出、缓存读写与全程平均输出速度。执行详情汇总有记录的轮次，缺失用量时不作估算。可选 MODEL_PRICING 为 JSON，填写 currency（CNY 或 USD）和每百万 Token 的 input、output、read、write 单价。仅在涉及的单价齐全时显示预估费用，实际费用以服务商账单为准。

## 附件和文件下载

通过回形针、拖放或粘贴添加文件，发送前可以移除附件。每轮最多 5 个，单个最大 5 MiB，合计不超过 10 MiB。

- 支持 UTF-8 文本、Markdown、CSV、JSON、常见源代码以及 PDF、DOCX、XLSX、PPTX 的文本提取。每轮提取总量上限为 60000 字符。PDF 最多 100 页，需要可提取的文字层，暂不提供 OCR。Office 文档不保留原始版式。
- PNG、JPEG、WebP 作为图片发送给模型，识别需要服务商和当前模型支持图片输入。
- 试用时可上传一份 CSV 并发送“按类别汇总，生成可下载的 report.md”。执行过程显示解析和工具状态。模型调用 save_file 后，成功的回复下会出现下载卡片。支持 MD、TXT、CSV、JSON。离线演示可下载提取文本。
- 原件和产物保存在 PostgreSQL。模型会收到提取的内容或图片，SDK 本地记录也可能包含这些数据。下载校验文件与会话的归属。当前为单用户本地服务，未提供用户身份验证，请勿直接暴露至公网。

## 结构与契约

```text
apps/web (assistant-ui + React + Vite)
  └─ REST / SSE → apps/control-plane (Fastify)
                    ├─ Drizzle → PostgreSQL
                    └─ POST /execute → apps/agent-server (Fastify + Claude Agent SDK / Fake Harness)
```

各工作区继承 tsconfig.base.json，使用严格类型检查。共享 Zod 契约在 packages/protocol。Web 用 ExternalStoreRuntime 将服务端快照转换为消息。数据库初始化与迁移脚本在 apps/control-plane/src/001.sql 至 009.sql。

| 接口 | 用途 |
| --- | --- |
| GET /v1/runtimes | 查询固定实例池的实时状态 |
| GET /v1/capabilities | 查询当前模型的名称及 ref，配置缺失时 target 为 null |
| GET / POST /v1/sessions | 列出或创建会话。提交 `{"ref":"<target.ref>"}` 绑定当前模型，省略 ref 使用离线演示 |
| GET /v1/sessions/:id/runs | 查询历史和当前状态 |
| POST /v1/runs | 首条消息，携带 Idempotency-Key。正文和附件格式与会话内提交相同，可选 ref 绑定模型 |
| GET /v1/submission | 请求头携带 Idempotency-Key，首发省略 sessionId，续发用查询参数 sessionId。返回 id、sessionId 或 null |
| POST /v1/sessions/:id/runs | 发送 `{"text":"计算 24 × 7"}`，可选 files 数组中每项包含 name 和 Base64 编码的 data，请求头 Idempotency-Key 为 UUID |
| GET /v1/sessions/:id/files/:fileId | 下载该会话的原件或生成文件 |
| GET /v1/runs/:id/events | SSE 依序重放并订阅 Run 事件，可传 after 或 Last-Event-ID |
| PUT /v1/runs/:id/feedback | 提交 value 为 up、down 或 null 的反馈 |
| POST /v1/runs/:id/cancel | 停止当前 Run，保留已有输出 |

## 发送与重试

网页首发在一个事务中创建会话、Run、初始事件和附件。首发键在会话表中唯一，续发键在目标会话内唯一。客户端应为每次有意发送生成新的 UUID，未确认时用同一 Idempotency-Key 和原始请求重试。

- 网络错误或请求超时后，网页自动重试一次。仍未确认时恢复输入框，原样再次提交会复用该键。更换模型、修改正文、附件名、顺序或内容会作为新提交。收到确认后即使发送相同内容也生成新键。
- 每个会话和新会话入口各保留最近一次待确认提交。当前标签页的 sessionStorage 只保存键和请求摘要。刷新后先查回执，已提交则加载会话。未提交的正文和文件无法通过摘要还原。禁用浏览器存储时仅在页面内存中保留重试信息。
- 服务端对同键同内容返回原 Run。HTTP 409 的 KEY_CONFLICT 表示同键内容不一致，SESSION_BUSY 表示会话已有其他任务运行。收到提交确认只表示请求已入库，实际结果以 Run 终态为准。

## SSE 断点续传

每次递增 Run 序号时，PostgreSQL 触发器在同一事务内追加一条 run_events 记录。事件与 Run 同生命周期。新 Run 从序号 0 开始，升级前的历史 Run 仅有一条原序号快照，无法恢复当时的逐字输出。

- 首次订阅可传 `?after=序号`，只读取严格大于该值的事件。省略时从首条可用事件开始。浏览器重连发送的 `Last-Event-ID` 优先。游标超过最新序号返回 400，已读到终态且没有新事件时返回 204。
- 每帧的 `id` 等于数据中的 `sequence`。JSON 包含 `runId` 和 `type`。创建、终态和快照携带完整 Run。派发、正文、思考和工具更新分别使用 `run.started`、`message.delta`、`thinking.timing`、`thinking.delta` 和 `tool.updated`。外部旧客户端需按共享协议升级。
- 订阅方先监听通知，再每页读取最多 64 条。LISTEN/NOTIFY 只发送 Run ID，每 10 秒心跳时补查遗漏。前端忽略重复序号，遇到无效增量从最后成功应用的序号重新订阅。关闭页面只断开订阅。

## 检查

- `pnpm lint` 检查格式、导入和代码规范，`pnpm format` 统一格式。
- `pnpm build` 检查各包与测试的类型，构建 Web。后端用 tsx 运行源码。
- `pnpm test` 运行 Vitest，使用本地 Messages 服务验证真实 SDK 流式输出与第二轮历史，无需密钥。
- 设置 NAVI_TEST_DATABASE_URL 指向专用空 PostgreSQL 测试库，运行 `pnpm test:pool`。测试会写库并领取队列任务，验证多控制面容量竞争、强杀实例后 SDK 续接、全池离线与恢复、SSE 跨页回放和事务回滚。使用本地 Messages 服务。
- 启动应用后运行 `pnpm e2e`。Playwright 使用本机 Chrome，验证分段输出、执行中及结束后刷新、停止、幂等和并发冲突。另有桌面和窄屏回归测试覆盖思考区、排版和复制。测试会在当前库创建演示会话，可通过 NAVI_E2E_URL 指定独立测试服务。

## 边界

多个控制面可共用 PostgreSQL 领取任务，每个控制面最多同时执行 4 个 Run。升级前先停止旧控制面。排队和执行中的任务均显示 RUNNING。租约过期后，未派发的任务可重新领取，已派发的任务进入 INTERRUPTED，需确认结果后再重试。详见 [Run 可靠性红线](./LESSSIONS.md)。

SDK 只允许进程内的 save_file 工具，关闭内置工具与外部 MCP，每次请求最多 6 个 SDK 回合。单轮上限为 180 秒和 128000 个输出字符。显式停止会中止内部 HTTP 请求并通知 SDK，已经产生的模型用量可能仍会计费。跨主机 Workspace 恢复尚未实现。

离线演示支持整数加减乘法、反转文本、问候或回显。会话、输出与 SDK 历史均在本机明文保存，未实现用户鉴权，仅在受信任的单用户环境使用。不要将密钥放入消息、前端变量或版本库。
