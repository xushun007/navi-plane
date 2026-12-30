# Agent 注册与版本绑定

[文档导航](README.md) · [模型配置](models.md) · [多实例调度](scheduling.md) · [Codex App Server](codex.md)

## 注册与使用

在 Agent Server 的运行环境或根目录 `.env` 配置下列变量，重启相关实例。Compose 已将 `NAVI_AGENTS` 传给两个 Agent Server。每个定义共用该实例的模型服务地址与凭证，可以选择不同的模型。

```dotenv
MODEL_BASE_URL=https://example.org/anthropic
MODEL_API_KEY=
MODEL_NAME=default-model
NAVI_AGENTS='[{"id":"editor","name":"文字编辑","description":"润色草稿并解释修改","model":"default-model","instructions":"保留原意，先给出改写，再列出修改理由。","tools":[]},{"id":"report","name":"报告助手","description":"按需生成报告文件","model":"report-model","instructions":"说明结论与依据，标出缺失数据。","tools":["save_file"]}]'
```

替换服务地址、模型名和密钥。若进程环境已设置任一模型连接变量，进程环境是整组模型配置和 Agent 定义的来源。避免从另一份配置拼接地址、密钥和内部指令。

新会话可以直接发送消息。有多种选择时，点击输入框左下角的助手名称，按用途切换助手。同一 Agent ID 只显示一次。优先选通用助手的无沙箱配置。没有通用助手时从已注册的 Agent 中选择。发送会消耗真实模型额度。

在会话设置中按需展开「高级设置」，可切换执行引擎、模型、运行环境和联网权限。只显示健康实例支持且有多个选项的设置。云端 Linux 可查看限定联网的域名。相同组合有多个配置时，还可以选择存储或配置版本。点击「应用」更新当前草稿的选择，取消或按 Esc 保留原选择。

在「能力中心 → 内置工具」或已有会话的「执行详情」可查看引擎支持的交互。Claude 支持原生续接和可展示的思考文本，Codex 通过历史补入续聊，仅展示思考状态。两者支持运行中追加和用量统计。实际恢复范围、思考和用量取决于本轮收到的事件。文件恢复不会回退对话。

[引擎能力声明](../packages/protocol/src/public.ts)由 Web 和控制面共享，按会话绑定的引擎选择。外部 HTTP 任务可报告用量，离线会话和未知引擎不开放追加。接入新引擎时需显式声明并验证支持的能力。

发送首条消息时仅提交选择对应的完整 ref。会话创建后固定绑定，配置下线时保留历史并暂停发送。旧离线会话沿用原绑定，网页无法新建离线会话。

## 配置约束

| 字段 | 含义 |
| --- | --- |
| `id` | 同一实例内唯一，1–64 位，以英文字母或数字开头，后续允许字母、数字、点、下划线和连字符 |
| `name` / `description` | 公开显示名和可选说明，分别最多 64 和 240 字符 |
| `harness` | 可选 `claude`（默认）或 `codex`。分别使用 `MODEL_*` 和 [`NAVI_CODEX_*`](codex.md) 连接配置 |
| `model` | 服务支持的模型名，1–128 字符。与对应连接的模型名一致时沿用该连接的计价配置 |
| `instructions` | 受信任的系统指令，1–16000 字符，在基础规则之后提供给模型 |
| `tools` | 默认 `[]`。按需组合 `save_file` 和 `bash`，禁止重复。各模式都能读取上传附件 |
| `skills` / `mcp` | 可选的技能名和 MCP 服务名数组。见 [配置与验证](capabilities.md) |

未设置、空字符串或 `[]` 不注册自定义 Agent，通用助手取决于模型配置。单实例最多 64 个定义。重复 ID、未知字段、非法工具或缺少有效的服务地址及凭证会使已配置自定义 Agent 的实例拒绝启动。指令会发送给模型，可能被模型复述，请勿将凭证写入任何 Agent 字段。此选项控制单个 Agent 的可用工具，默认模型仍保留文件工具。

## 版本、路由与排查

- `GET /v1/capabilities` 保留默认模型 `target`，并返回健康实例的 `agents` 列表。`defaults` 提供多种通用助手配置。目标公开 `harness`、`model`、`ref`、沙箱与网络能力和可选的 `agent` 字段 `id/name/description/tools`。旧配置省略 `harness` 时按 Claude Agent SDK 处理。内部指令、服务地址和密钥不会写入这些字段。
- 创建会话或首次发送只需携带对应的 `ref`。控制面从健康节点解析可信配置，把公开目标存为 `session.target`。后续 Run 沿用该目标。客户端无法通过请求覆盖指令或权限。
- 指纹由版本标记、规范化后的服务地址与完整 Agent 定义生成。调整指令、模型、权限或展示信息都会生成新版本。更换密钥不会改变绑定。默认模型按服务地址、模型名和沙箱开关生成版本指纹。
- 多个实例提供同一版本时按指纹去重和调度。同一组合的不同版本在高级设置中以指纹前缀区分。Agent Server 会按自身配置再次核对版本，不会自动降级到其他版本或默认模型。
- 若指定版本已下线，已有历史仍可查看。恢复相同配置的实例可继续原会话，也可选择新版本创建会话。旧版本不会自动归档，部署前请自行保留配置副本。

## 离线验证

`pnpm exec vitest run tests/unit/config.test.ts tests/unit/registry.test.ts` 检查配置和路由。在专用测试库设置 `NAVI_TEST_DATABASE_URL` 后运行 `pnpm exec vitest run tests/integration/agents.test.ts`。该测试启动两个 Agent Server，使用已安装的 Claude Agent SDK 向本地 Messages 服务发送请求，检查实际工具、指令、路由和会话绑定。前端用例位于 [agents.spec.ts](../tests/e2e/agents.spec.ts)。

## 通用会话沙箱

在根目录 `.env` 设置 `NAVI_DEFAULT_SANDBOX=true` 并重启 Agent Server 即可为默认模型开放沙箱，沙箱配置参与版本绑定，已有会话须保留原版本的可用实例。示例配置默认关闭。浏览器在输入框上方显示实际沙箱类型。自定义 Agent 的权限由其 `tools` 决定。

- Bash 工具提供 just-bash 的命令子集、WebAssembly Python 和 QuickJS，使用 `python3 -c 'print(6*7)'` 或 `js-exec -c 'console.log(6*7)'`。解释器各自的执行预算为 6 秒。沙箱启用了执行这些解释器所需的 Node worker 权限。
- 工具只提供虚拟命令和文件系统。没有宿主机 shell、sudo、原生 Node、任意联网和软件安装。命令列表不开放 rm。脚本仍可以修改或删除虚拟工作区内的数据，请保留重要文件的独立副本。公开源码挂载为只读。
- 打开「执行过程」可查看命令及退出码。询问“请复盘上轮为什么失败”可以触发 [review_run](context.md#执行复盘)，只读取本会话的执行摘要。

## Bash 工作台

默认使用 just-bash。启用远程 Linux 请参阅[云沙箱配置与验收](sandbox.md)。以下虚拟命令与 GitHub 下载规则适用于本地模式。

在 `NAVI_AGENTS` 数组内加入以下定义并替换模型名。保存后新建会话选择「Bash 工作台」。注册自定义 Agent 不会改变默认模型的沙箱开关。

```json
{"id":"bash-workspace","name":"Bash 工作台","description":"在虚拟文件系统处理附件和数据","model":"default-model","instructions":"调用 bash 执行计算并核实结果。","tools":["bash","save_file"]}
```

试着发送「用 Bash 计算 1 到 100 的和，保存在 total.txt」，下一轮发送「读取 total.txt 并加 7」。可以上传 CSV，用 `awk` 处理 `/input` 内的提取文本。要下载文件，需让模型另外调用 `save_file`。

`save_file` 接受文件名 `name` 和 UTF-8 文本 `content`，支持源码与无扩展名的文本文件。启用 Bash 后，可用 `sourcePath` 代替 `content`，直接发布当前会话内的文件，例如 `{"name":"app.js","sourcePath":"/work/app.js"}`。两种来源只能选一个。仅写入沙箱不会生成下载卡片。每轮最多发布 5 个文件，详见[项目预览](artifacts.md#多文件项目预览)。

- 使用 [just-bash](https://github.com/vercel-labs/just-bash) 的内存文件系统。每条命令在独立的 Node 权限受限子进程执行，默认从 `/work` 开始。支持管道、重定向、grep、rg、awk、jq 等。不提供宿主文件、任意联网、任意宿主程序或包管理器。
- 命令退出码为零且控制面确认 Bash 成功步骤后，`/work` 文件和目录可跨轮恢复。任务中断后可在原会话继续，先检查已有文件再补齐。未确认的命令可能丢失。环境变量、当前目录、权限元数据与 `/input` 不跨命令保存。附件按当前轮重新载入。工具调用和输出会进入模型上下文与 SDK 会话，避免提交凭证。
- 每条命令限 16000 字符，解释器预算 8 秒，子进程上限 12 秒。标准输出和错误各保留前 8192 个字符。累计持久化最多 2048 个文件及目录，文件总计 16 MiB、单文件 2 MiB。解释器和 Node 权限限制不能代替面向不可信租户的容器隔离。

## 在会话里下载 GitHub 公开源码

使用 Bash 工作台。默认须在当前用户消息写明 `owner/repo`，需要允许指定会话自行选择仓库时，在 Agent Server 配置 `NAVI_GITHUB_SESSIONS`，多个会话 UUID 用逗号隔开。保持两台实例配置一致。该权限允许模型自主向 GitHub 请求公开路径，路径可能暴露在对方日志中，仅对可信会话启用。

以下每一行应单独调用 Bash。仅前三条是平台提供的公开 GitHub 只读请求，支持目录、单文件或整仓归档，不执行宿主机 Git。

```sh
github-list NousResearch/hermes-agent agent
github-download NousResearch/hermes-agent agent/trajectory.py
github-download octocat/Hello-World
cat /repos/nousresearch/hermes-agent.revision
head /repos/nousresearch/hermes-agent/agent/trajectory.py
```

首次下载固定默认分支提交，保存到会话快照。成功后可跨轮读取。每个会话限 3 个仓库，每仓选整包或按文件下载一种模式。按文件下载限 32 个路径项（含目录），每文件 2 MiB。归档限 96 MiB、解压后 320 MiB 和 30000 个条目，仅提取不超过 2 MiB 的普通文件，跳过链接。只读挂载在 `/repos`，不含 Git 历史，下载的代码不会自动运行。大型仓库优先使用目录和单文件。受 GitHub 匿名请求配额限制。

网页「执行过程」显示完整工具输入到达后的命令摘要，点击展开输出与错误。命令与标准输出各保留前 2048 个字符，标准错误 1024 个。命中敏感内容规则的字段隐藏，规则无法识别所有凭据。默认不限制模型轮次或工具步骤总数。用户可主动停止，单条命令仍受沙箱资源限制。命令摘要仅对启用记录后的新请求可用。

## 外部任务智能体

适用于已有独立 HTTP 服务、希望从任务中心接单的智能体。服务只需实现一个 POST 接口。Navi 的 Agent Server 负责平台协议和执行租约，外部服务自行管理模型与工具。默认不连接外部服务。

### 注册

在受信任的 Agent Server 进程环境中配置 `NAVI_EXTERNAL_AGENTS` 后重启。也可以沿用本文开头的根目录环境文件选择规则。部署时由密钥管理服务注入完整配置，切勿将真实凭据提交到 Git。示例中的 token 需替换为服务专用的随机密钥。

```dotenv
NAVI_EXTERNAL_AGENTS='[{"id":"review","name":"独立评审","description":"检查显式提交的变更清单","version":"v1","endpoint":"https://review.example.org/task","token":"<替换为独立随机密钥>"}]'
```

- 每实例最多 32 个，id 与本实例已有智能体不能重复。仅 HTTPS 或本机回环 HTTP。地址禁止附带凭据、查询串和片段。请求不跟随重定向。
- 在「任务中心 → 新建任务 → 执行智能体」选择服务，或从 `GET /v1/capabilities` 读取 agents 中的 ref 作为 assigneeRef。版本、公开描述或地址改变时生成新 ref。轮换密钥保留 ref。配置只代表已注册，无法保证外部服务在线。服务不可用时不切换到其他智能体。
- 注册后所有能使用该执行池的账号均可指派。仅接入可信且允许接收这些数据的服务。先升级全部控制面及相关 Agent Server。此版不支持向外部智能体挂载仓库、工作区、平台工具或传递历史会话。建议通过[输入文件绑定和结构化交付](tasks.md#绑定已发布的输入文件)提供变更清单和评审格式。外部任务的会话仅供查看和停止，下一轮回到任务中心发起。

### 请求与返回

每个 Run 发送一次 JSON POST，带 `Authorization: Bearer <token>`、`Idempotency-Key: <runId>` 和 `Accept: application/x-ndjson`。服务需校验令牌，按 runId 去重。请勿使用 taskId 去重，同一任务可主动执行多轮。

```json
{
  "protocol": "navi-task-v1",
  "agentId": "review",
  "version": "v1",
  "runId": "11001100-1111-4111-8111-111111111111",
  "taskId": "22002200-2222-4222-8222-222222222222",
  "stage": 1,
  "inputVersion": "v1",
  "text": "本轮完整任务说明及执行指令",
  "files": [],
  "resultSchema": {"type":"object","properties":{"verdict":{"type":"string"}},"required":["verdict"],"additionalProperties":false}
}
```

files 元素为 `{name,data}`，data 是原文件的 Base64。resultSchema 仅在最终阶段且声明了格式时传递。服务返回 HTTP 200，按 UTF-8 每行一个 JSON 对象，进度可省略。示例为两行 NDJSON。

```ndjson
{"type":"plan","plan":[{"title":"检查变更","status":"in_progress"}]}
{"type":"result","answer":"{\"verdict\":\"revise\"}"}
```

- plan 为当前计划全量快照，1 到 50 项。状态支持 pending、in_progress、completed。重复快照不刷新空闲计时。仅在确有进展时上报。
- result 是终止帧，answer 为非空文本，最多 65536 个 UTF-16 单元。结构化交付须将 JSON 序列化为 answer 字符串，并满足 64 KiB 限制。可选 usage 沿用平台[用量结构](../packages/protocol/src/public.ts)。缺失用量时，配置了费用或 Token 上限的任务可能无法启动下一轮。
- 总响应最多 512 KiB。不允许下发平台控制事件。异常状态、无结果断流或格式错误会标记执行失败。未确认的请求不会自动重发。停止或超时会关闭 HTTP 连接，服务端需监听断开并终止实际工作。断开无法撤销已发生的副作用。

接入回归见[独立 HTTP 服务联测](../tests/integration/external-agent.test.ts)。本地浏览器验收可指定 NAVI_E2E_URL 和 NAVI_E2E_EXTERNAL_REF 后运行 tests/e2e/external-agent.spec.ts，限专用测试服务。
