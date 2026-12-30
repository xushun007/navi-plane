# HTTP API 与 SSE

[项目首页](../README.md) · [文档导航](README.md)

通过 Web 代理访问 `http://127.0.0.1:4173/v1`。接口类型见 [共享协议](../packages/protocol/src/index.ts)。示例使用离线演示，请在同一个终端中执行，需安装 `curl` 和 `uuidgen`。

默认单人模式无需凭证。启用[本地多用户认证](identity.md)后，每条请求都需要 HTTP Basic，例如在下方 curl 命令增加 `-u alice` 并交互输入密码。身份由服务端配置决定，正文中的用户字段不能指定归属。身份无效返回 401。访问其他用户或不存在的资源均返回 404，查询不到幂等回执返回 `null`。

## 复用项目背景

每个项目仅对创建者可见，包含名称、说明和引用链接。可以让多个会话和任务使用同一份背景，各自的对话、文件与工作区仍独立管理。

| 接口 | 行为 |
| --- | --- |
| `GET /v1/projects` | 返回自己的项目数组，每项包含 `id` 和下列字段 |
| `POST /v1/projects` | 创建项目，需 UUID 格式的 `Idempotency-Key`。同键同内容返回当前记录，内容不同返回 409 |
| `PUT /v1/projects/:id` | 用完整请求体更新项目，返回更新后的记录 |

```json
{
  "name": "结算服务",
  "description": "以月度账单为准。",
  "resources": [
    { "kind": "repository", "url": "https://example.org/team/billing" },
    { "kind": "document", "url": "https://example.org/docs/billing" }
  ]
}
```

名称限 1–80 字符，说明最多 2000 字符。无说明或链接时传 `""` 和 `[]`。最多 8 条 HTTPS 链接，每条最多 512 字符，禁止账号凭据、查询串和片段。服务不会自动打开链接、克隆仓库或授予访问权限。

在 `POST /v1/runs` 首条消息、`POST /v1/sessions` 或 `POST /v1/tasks` 请求体中可选传入 `projectId`。关联已有会话的任务继承其项目，传入冲突的项目返回 404。续发消息不接受切换项目。未选项目时原有流程不变。

项目背景在每轮提交时保存快照，后续编辑从下次提交生效。内置 Claude 和 Codex 会将背景作为参考数据发送给模型，原始消息保持不变。外部任务执行器不接收项目背景。请勿填写密钥或其他不应发送给模型的信息，修改项目不会清除先前的快照和模型历史。

## 发送首条消息

```sh
base=http://127.0.0.1:4173/v1
key=$(uuidgen)
curl -sS "$base/runs" \
  -H "Idempotency-Key: $key" \
  -H "Content-Type: application/json" \
  -d '{"text":"计算 24 × 7"}'
```

响应中的 `id` 是 Run ID，`sessionId` 用于续发。如果没有收到响应，用同一个键查回执。

```sh
curl -sS "$base/submission" -H "Idempotency-Key: $key"
```

## 接口索引

| 接口 | 用途 |
| --- | --- |
| GET /v1/me | 获取当前身份的 tenantId 和 ownerId |
| GET /v1/runtimes | 查询固定实例池的实时状态 |
| GET /v1/capabilities | 查询当前模型的名称及 ref，配置缺失时 target 为 null |
| GET / POST /v1/sessions | 列出或创建会话。提交 `{"ref":"<target.ref>"}` 绑定当前模型，省略 ref 使用离线演示 |
| GET /v1/sessions/:id/runs | 查询历史和当前状态 |
| POST /v1/events | [认证事件提交与去重](http-events.md)，返回 Run 和 Session ID |
| GET /v1/runs/:id | 查询当前用户可见的 Run 状态与结果，见[事件回执](http-events.md) |
| POST /v1/runs | 首条消息，携带 Idempotency-Key。附件仅接受 name 与 Base64 编码的 data，可选 ref 绑定模型 |
| GET /v1/submission | 请求头携带 Idempotency-Key，首发省略 sessionId，续发用查询参数 sessionId。返回 id、sessionId 或 null |
| POST /v1/sessions/:id/runs | 发送 `{"text":"计算 24 × 7"}`，可选 files 数组可混合上传项（name 和 Base64 编码的 data）与同会话原件引用 `{"fileId":"<UUID>"}`，按数组顺序处理，拒绝重名、跨会话和输出文件引用，请求头 Idempotency-Key 为 UUID |
| GET /v1/sessions/:id/files/:fileId | 下载该会话的原件、生成文件或指定版本 |
| GET /v1/sessions/:id/files/:fileId/versions | 使用原始 HTML 输出文件 ID 查询版本，按创建顺序返回文件元数据 |
| GET /v1/sessions/:id/files/:fileId/project-versions | 查询项目历史版本 |
| POST /v1/sessions/:id/files/:fileId/versions 或 project-versions | 禁止手动保存，返回 403 READ_ONLY |
| PUT /v1/sessions/:id/workspace/file | 禁止从工作区面板写入，返回 403 READ_ONLY |
| GET 或 POST /v1/runs/:id/project-review | 查询或提交项目审阅决定，仅允许采纳与 Agent 输出逐文件一致的内容或拒绝提案 |
| GET /v1/runs/:id/trace | 302 打开对应的 Langfuse 追踪。无记录返回 404，同项目实例不可用或链接解析失败返回 503 |
| GET /v1/runs/:id/events | SSE 依序重放并订阅 Run 事件，可传 after 或 Last-Event-ID |
| PUT /v1/runs/:id/feedback | 提交 value 为 up、down 或 null 的反馈 |
| POST /v1/runs/:id/approval | 提交工具步骤的 `{id, allow}`。首次保存和相同决定重试返回 204，决定冲突或无权提交返回 409 |
| GET /v1/runs/:id/approval/:stepId | 查询当前账号的工具确认回执，返回 runId、id、allow、decidedAt（UTC）、owner、runtimeId。没有记录或不可见返回 404。回执仅表示决定已保存 |
| POST /v1/runs/:id/cancel | 停止当前 Run，保留已有输出 |

## 发送与重试

网页首发在一个事务中创建会话、Run、初始事件和附件。首发键在会话表中唯一，续发键在目标会话内唯一。客户端应为每次有意发送生成新的 UUID，未确认时用同一 Idempotency-Key 和原始请求重试。

- 网络错误或请求超时后，网页自动重试一次。仍未确认时恢复输入框，原样再次提交会复用该键。更换模型、修改正文、附件名、顺序或内容会作为新提交。收到确认后即使发送相同内容也生成新键。
- 每个会话和新会话入口各保留最近一次待确认提交。当前标签页的 sessionStorage 只保存键和请求摘要。刷新后先查回执，已提交则加载会话。未提交的正文和文件无法通过摘要还原。禁用浏览器存储时仅在页面内存中保留重试信息。
- 首条消息按租户、用户和提交键去重，续发还限定会话。相同作用域内的同键同内容请求返回原 Run。HTTP 409 的 KEY_CONFLICT 表示同键内容不一致，SESSION_BUSY 表示会话已有其他任务运行。收到提交确认只表示请求已入库，实际结果以 Run 终态为准。

### 仅续接最新中断轮次

在 `POST /v1/sessions/:id/runs` 中可选传入 `{"text":"继续","continueFrom":"<中断的 Run UUID>"}`。服务端先匹配已提交的幂等回执。若是新提交，在同一事务内持有会话行锁，确认最后一轮的 ID 等于 `continueFrom` 且状态为 `INTERRUPTED` 后才创建 Run。条件失效时返回 HTTP 409 和 `{"code":"STALE_CONTINUATION"}`，不执行新任务。此时应刷新历史并由用户决定下一步。

未确认时使用原请求键和相同的 `continueFrom` 重试。手动输入“继续”按普通消息处理。首发接口不接受 `continueFrom`。

### 引用已保存的 HTML

仅在会话内发送时，可显式绑定一个 HTML 输出的最新保存版本。先用原始文件 ID 获取版本列表，取最后一项的 ID 作为基准，再提交到 `POST /v1/sessions/:id/runs`。

```json
{
  "text": "把页脚改为本季度数据",
  "artifact": {
    "fileId": "8a9dbf3d-d1c2-4396-aa78-84ef0035cfdf",
    "baseId": "4d441075-35cb-40aa-b140-e7f0ac506ad7"
  }
}
```

- 只有原版时两个 ID 相同。不同会话、无权限或不是 HTML 原始输出时返回 404。基准过期返回 409 `STALE_VERSION`，请先重新读取版本。首发接口不接受引用。
- `artifact` 只接受这两个 ID。重试保留原引用和请求键，即使版本已经推进也会返回原 Run。相同请求键改动或移除引用返回 409 `KEY_CONFLICT`。
- 服务端读取保存的源码并校验 SHA-256，作为不可信资料提供给当前模型。源码会进入模型请求和 SDK 会话历史。Run 和 SSE 的引用字段只包含 ID。手动新增版本会收到 403 `READ_ONLY`。
- 成功调用 `save_file` 且文件名完全匹配时，控制面在 Run 成功事务中追加版本。返回的输出文件通过 `originalId` 指向原始 HTML，读取版本列表时使用 `originalId ?? id`，下载该次结果仍使用 `id`。不同名输出或未绑定时各自建立独立历史。只回复文字不会新增版本。

## SSE 断点续传

将下面的 `RUN_ID` 换成首发响应的 `id`。第一条命令读取全部可用事件。第二条命令示范已处理序号 1 后如何继续。

```sh
run_id=RUN_ID
curl -N "$base/runs/$run_id/events"
curl -N "$base/runs/$run_id/events" -H 'Last-Event-ID: 1'
```

每次递增 Run 序号时，PostgreSQL 触发器在同一事务内追加一条 run_events 记录。事件与 Run 同生命周期。新 Run 从序号 0 开始。

- 首次订阅可传 `?after=序号`，只读取严格大于该值的事件。省略时从首条可用事件开始。浏览器重连发送的 `Last-Event-ID` 优先。游标超过最新序号返回 400，已读到终态且没有新事件时返回 204。
- 每帧的 `id` 等于数据中的 `sequence`。JSON 包含 `runId` 和 `type`。`run.created`、`run.finished` 和 `run.snapshot` 携带完整 Run。派发、正文、思考和工具更新分别使用 `run.started`、`message.delta`、`thinking.timing`、`thinking.delta` 和 `tool.updated`。外部旧客户端需按共享协议升级。
- 订阅方先监听通知，再每页读取最多 64 条。LISTEN/NOTIFY 只发送 Run ID，每 10 秒心跳时补查遗漏。前端忽略重复序号，遇到无效增量从最后成功应用的序号重新订阅。关闭页面只断开订阅。

## 订阅任务事件

`GET /v1/tasks/events` 提供当前租户、当前用户的 SSE 流。一个连接覆盖该用户的全部 Task，单项任务交付后连接继续保留。默认从 0 开始，按 `sequence` 升序补读。只记录迁移 019 生效后的变化。

```sh
curl -N "$base/tasks/events?after=0"
```

```text
id: 3
data: {"sequence":3,"taskId":"cf1b7ca7-382d-4284-90e7-4536e339f699","revision":1,"stage":1,"type":"task.review","runId":"c1a49da7-4b3d-4342-99d2-2cb809030017","runStatus":"SUCCEEDED","createdAt":"2026-12-30T00:00:00.000Z"}
```

首次接入已有任务时，先调用 `GET /v1/tasks/events/cursor` 获取 `{"sequence":N}`，再分页读取 `GET /v1/tasks`，最后从 `?after=N` 补读。这样初始化期间的变更可能重复出现，可以按任务 ID 刷新。断线后传 `Last-Event-ID` 或 `after`，前者优先。负数、小数和超出当前游标的值返回 400。

按租户、用户和 `sequence` 去重，业务处理成功后再保存游标。若处理包含外部写入，也要用同一组标识保证幂等。Run 结束时 Task 的 `revision` 可能不变，不能拿它当消费游标。

| 事件 | 含义 |
| --- | --- |
| `task.created`、`task.updated` | 创建、重新指派或采纳计划 |
| `task.started` | 一次执行已入队，含重试与自动纠错 |
| `task.blocked` | 调度失败，或执行失败、中断、被停止 |
| `task.checking`、`task.review` | 正在自动核验、等待人工验收 |
| `task.changes_requested`、`task.advanced` | 要求修改、验收通过并进入下一阶段 |
| `task.delivered`、`task.cancelled` | 最终验收通过、任务取消 |
| `task.advice_started`、`task.advice_finished` | 顾问执行入队、结束 |

`stage` 表示变更后的阶段。`runId` 可空，`runStatus` 仅在 Run 结束产生的事件中给出。事件不携带任务输入、结果正文、错误详情或日志。按需读取 `GET /v1/tasks/:id` 获取最新状态。依赖解锁、父任务进度等汇总变化由关联任务事件驱动刷新，不额外发送汇总事件。

## 运维看板

访问独立页面 [`/dashboard`](http://127.0.0.1:4173/dashboard)。页面每 30 秒拉取一次只读快照，可暂停自动刷新或手动刷新。节点接单变更和沙箱释放均需单独确认。普通会话页不会加载看板数据。自建静态托管时参见[路由设置](development.md#会话地址)。

`GET /v1/dashboard?hours=24` 沿用控制面的身份校验。默认取最近 24 小时，也可传 `1` 或 `168`。时间范围影响趋势、用量、耗时与最近异常。当前并发、进行中请求和节点探测始终取实时状态。请求失败时标识上次读取的数据，遇到 401 或 403 则清空页面数据。

| 指标 | 统计口径 |
| --- | --- |
| 账号执行 | 当前租户和用户拥有的 Run，包含对话与任务执行。一个任务可能产生多个 Run |
| 当前并发 | 已派发和正在预检的执行数，另列排队数。配置了账号上限时显示分母 |
| 节点 | 与 `/v1/runtimes` 共享探测结果，在线数包含暂停接单的节点。已用名额和容量只统计在线且接单的节点 |
| 成功率 | 按结束时间落在窗口内的成功次数除以成功、失败、中断之和。取消单列。无样本显示横线 |
| P95 | 成功 Run 从提交至结束的第 95 百分位时长，包含排队 |
| Token | 已上报完整用量的执行记录，合计输入、输出、缓存读取与写入。缺失的用量不计为零 |
| 最近异常与进行中 | 分别展示最新 10 条异常和最早提交的 10 条未结束请求。可打开对应会话，异常可展开[诊断详情](incident-diagnostics.md) |
| [我的云沙箱](dashboard-sandboxes.md) | 当前账号已登记的实例状态与回收安排，自动刷新不触发云端核对 |

接口不提供跨账号执行明细、消息、原始故障文本、模型密钥或节点端点。开发模式采用共享本地身份，独立路径本身不提供额外访问控制。

### 暂停、排空与恢复接单

在 `/dashboard` 的执行节点区，[授权账号](identity.md#共享节点管理授权)可以确认暂停或恢复。暂停阻止该 Runtime 接收新的 Run 派发，已获授权的请求仍可开始和完成。若还有执行中的请求，展示「排空中」。探测活跃数和数据库在途派发数都归零后展示「已暂停」。暂停最后一个可用实例可能导致新请求排队超时。节点仍可处理健康检查和沙箱生命周期请求。此操作不会关闭进程或释放沙箱。

`POST /v1/runtimes/:id/admission` 使用节点的完整 Runtime UUID，请求体传目标 `paused` 布尔值和看板返回的 `admission.revision`，初始版本为 `null`。成功返回 204，无权限返回 403，实例已替换、无法确认或版本过期返回 409。响应丢失时刷新核对，不自动重发。决策记录在 PostgreSQL 的 `runtime_admission`，包含操作人、时间和版本。控制面重启后保留，Agent 进程重启后以新 Runtime ID 接单。
