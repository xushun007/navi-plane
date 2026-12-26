# 给 Agent 绑定 Skill 和 MCP

[Agent 注册与版本绑定](agents.md) · [本地评审技能](../skills/review-guide/SKILL.md) · [示例 MCP 服务](../apps/agent-server/src/examples/mcp.ts)

通用助手与自定义 Agent 共用服务端能力注册表，各自声明允许使用的 Skill 和 MCP 服务。默认不授权任何扩展。在「高级设置」或会话执行详情查看绑定名称、工具和版本。

## 能力中心

从侧边栏打开「能力中心」，用顶部选择器查看不同助手和运行配置。这里的选择只影响浏览范围，当前会话和输入草稿保持不变。

| 页面 | 操作与范围 |
| --- | --- |
| 技能 | 查看名称、说明、快捷命令和完整内容版本。启停偏好按租户、用户、版本保存在 PostgreSQL，同一用户的多个 Agent 若绑定同一版本，会共用该开关。 |
| MCP 服务 | 查看服务名、版本和获准工具。点击「测试连接」时选择一个匹配实例进行握手、发现和白名单校验。结果仅代表本次测试，切换页面后需要重新测试。 |
| 内置工具 | 查看当前配置可用的文件、项目、复盘和 Bash 工具及权限。运行时仍需满足项目选择、历史轮次等前提。 |
| 运行记录 | 查看自己全部会话中最近 100 个步骤，按任务开始时间和步骤顺序倒序排列。成功率只计算成功和失败的步骤，平均耗时只使用完整计时，包含参数准备。失败时展示退出码或失败类别，缺失的原因不会自动推断。 |

技能授权由服务端配置决定。个人开关只能在授权范围内停用或恢复。控制面在派发前读取偏好，执行器在分发技能文件和生成模型工具清单前过滤已停用的版本。正在执行的任务及历史上下文不受影响。新版本默认启用。控制面和执行器应一起部署，使用停用偏好的任务只会派发到支持过滤的实例。

连接测试复用官方 MCP SDK 及运行时相同的发现流程，浏览器只提交绑定引用和服务版本。不会发送模型请求或执行工具。运行记录仅投影步骤类型、技能或 MCP 调用名、状态、计时、退出码和步骤 ID，不返回文件名、原始命令、参数、输出或凭据。

## 从本地文件安装个人技能

GitLab、Gitee、私有仓库、内部制品库或离线交付的技能都可以通过文件导入。先从可信来源取得单个静态 `SKILL.md`，在「能力中心 → 技能」选择通用助手，点击「从文件安装」。文件需为 UTF-8 编码，最多 64 KiB。最小示例为

```markdown
---
name: release-check
description: 审查发布计划
---
列出缺失的验证步骤，并说明如何回滚。
```

点击「检查并预览」会把所选文件发送给 Navi Plane 服务端。不会连接原仓库或读取本机其他文件。检查规范化后的正文和 SHA-256 版本，确认可信后安装。新建通用助手会话，发送 `/release-check 检查明天的灰度计划`。展开技能可上传同名新版本、查看历史或回滚。

本地来源不验证原仓库身份或提交签名。摘要对应规范化后实际使用的内容。安装时重新检查内容和版本。禁止跨来源覆盖同名技能，上传文件不能替换已从 GitHub 安装的同名技能。暂不支持 ZIP、脚本、目录依赖或通过任意 URL 拉取。

## 从 GitHub 安装个人技能

在「能力中心 → 技能」选择通用助手配置，点击「从 GitHub 安装」。仅支持公开 GitHub 仓库中的单个静态文件。以下示例已在隔离环境验证。

| 输入项 | 示例 |
| --- | --- |
| 公开仓库 | `anthropics/skills` |
| 技能路径 | `skills/brand-guidelines/SKILL.md` |
| 提交 SHA | `719bc4d770751e89b8937629f83a2f87bcdef070` |

1. 输入仓库与路径。提交留空时解析默认分支当前的完整提交号，也可直接输入 40 位小写 SHA。
2. 点击「检查并预览」。核对固定提交、完整的待安装文本和来源许可。静态检查无法判断自然语言指令是否可信。外部内容可能诱导模型调用已有工具，请勿安装不信任的内容。
3. 点击「确认安装」。服务端重新读取相同提交，检查技能名、说明与内容摘要。客户端不能提交替换正文。
4. 新建通用助手会话，输入 `/` 选择技能。例如发送 `/brand-guidelines 只回答指南中的橙色色值`。当前会话及自定义 Agent 的绑定保持原样。
5. 在个人技能中展开已安装条目，点击「检查更新」。确认预览后切换版本，或通过「版本历史 → 回滚」恢复以前安装的版本。回滚使用本地存档，无需联网。新版本只影响新会话，旧会话继续使用创建时的内容。已停用的版本在恢复后仍受个人开关限制。

个人技能按租户、用户隔离。每人最多 16 个活跃技能、共 128 个版本。技能名固定绑定仓库和路径。每次发布校验前一版本，避免多个标签页相互覆盖。PostgreSQL 迁移 `003.sql` 增加版本表和会话绑定字段，执行器不依赖本地安装目录。不要在执行器尚未升级时发布个人技能。

只有当前消息开头的显式指令可以加载个人技能。正文作为用户级参考材料进入本轮请求，可能随原生会话历史保留。不会把个人技能注册为自动调用工具，不会复制目录资源、安装依赖、执行初始化脚本或新增工具授权。请留意当前助手已有的沙箱及外部工具权限。停用无法从历史消息中移除已发送的内容。

## 通用助手本地验证

在仓库根目录运行 `pnpm mcp:example` 并保持进程运行。它只监听本机 4590 端口，提供只读词条查询。使用现有模型配置，在本机 Agent Server 环境中设置以下变量。

```dotenv
NAVI_MCP_SERVERS='[{"name":"sample","url":"http://127.0.0.1:4590/mcp","tools":["lookup"]}]'
NAVI_DEFAULT_CAPABILITIES='{"skills":["review-guide"],"mcp":["sample"]}'
```

重启相关 Agent Server，打开新会话，保持「通用助手」。可以直接发送任务。

> 查一下本地词条 Navi，按评审指南评审「所有会话共享一个可写目录」，给出一个可验证的风险。

模型根据描述决定是否加载技能或调用工具。要明确指定技能，在新一轮消息开头输入 `/`，在建议中选择，或直接发送以下指令。

> /review-guide 评审所有会话共享一个可写目录的风险。

显式选择会把已授权的技能正文直接提供给本轮模型，并记录加载步骤。只识别开头的一个完整技能名，附件、历史和执行中追加的指令不会触发快捷命令。MCP 工具仍由模型按需调用。示例中的执行步骤名称为「加载技能 review-guide」和「调用 MCP 工具 sample.lookup」。服务停机或工具不兼容时，绑定该服务的运行会在模型调用前失败。

首次启用通用助手扩展后，原先无扩展的会话仍以原权限续聊。新会话使用新配置。已有扩展的会话保留版本绑定，后续修改配置时需保留匹配的运行节点。通用助手的 Bash 和文件权限沿用原策略。

## 自定义 Agent

自定义 Agent 在 `NAVI_AGENTS` 内独立声明权限。以下定义只允许评审技能和词条工具，替换模型名后可追加到原数组。

```json
{"id":"reviewer","name":"方案评审","model":"deepseek-v4.1-flash","instructions":"按评审指南给出有依据的意见，需要解释 Navi 时查询本地词条。","skills":["review-guide"],"mcp":["sample"]}
```

## 配置与版本

- `NAVI_SKILLS_DIR` 指向受信任、只读的服务端目录，默认使用仓库的 `skills/`。按 Agent 的 `skills` 名单读取 `<name>/SKILL.md`，最多 16 项。文件名和目录遵循 [Agent Skills](https://agentskills.io/specification) 约定。目录名用小写字母、数字和单个连字符，最长 64 字符。
- 使用静态子集。每份文件最多 64 KiB，YAML 中的 `name` 与目录一致，`description` 为单行，最多 1024 字符。允许附带 license、compatibility 和字符串 metadata。只分发名称、说明和正文。拒绝符号链接、动态命令、美元符号、权限与脚本配置。不会复制同目录资源。请勿写入凭据。
- `NAVI_MCP_SERVERS` 最多 8 项，Agent 通过 `mcp` 引用服务名。每个服务的 `tools` 明确列出最多 16 个工具。需要不同授权时配置不同名称和名单。删除绑定后可设 `enabled` 为 false。重复、缺失或已禁用的引用会导致配置校验失败。
- 版本随分发的 Skill 内容和 MCP 连接策略变化。会话固定绑定初始版本。滚动升级时保留旧版本节点可继续服务旧会话。令牌值轮换无需重建会话。MCP 版本标记的是地址、工具名单和凭据引用，远端服务代码及返回内容仍可能变化。
- 进程设置了任一模型连接变量时，整套配置来自进程环境。否则可使用根目录 `.env`。进程中任意 `NAVI_MCP_*` 覆盖会整体替换文件里的 MCP 配置。Compose 中回环地址指容器自身，外部服务请使用可访问的 HTTPS 地址，自定义技能目录需要只读挂载到每个 Agent Server。

## 运行边界

复用 Claude Agent SDK 的 Skill 工具、权限 Hook 和独立配置目录。模型先收到技能说明，调用才加载正文。Skill 不会增加工具权限。只在可信部署目录安装经审查的内容。需要固定来源时将技能文件随项目的 Git 版本一起发布。

MCP 复用 [官方 TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk) 的 Streamable HTTP 客户端。通过 Claude SDK 的进程内 MCP 服务映射允许的工具，以便在连接和调用阶段检查权限。仅支持 HTTPS 或本机 HTTP，禁用重定向、URL 凭据、查询串和片段。暂不支持 stdio、OAuth、远程安装及任意脚本。

需要 Bearer 凭据时在服务定义增加 `"tokenEnv":"NAVI_MCP_TOKEN_DOCS"`，将同名变量通过 Agent Server 环境注入。Compose 需显式为对应服务传入该变量。工具从 Agent Server 发出请求，独立于云沙箱网络限制。只配置可信地址和最小权限凭据，优先使用只读工具。工具调用时参数会发送给服务，文本结果会进入模型上下文。

## 导入 mcpServers 与诊断

Agent Server 支持 Claude 风格的 `mcpServers` JSON 子集。将配置内容放入 `NAVI_MCP_SERVERS`，通过独立的 `NAVI_MCP_POLICY` 逐个声明同名服务的授权。以下配置配合 `pnpm mcp:example` 使用。

```sh
NAVI_MCP_SERVERS='{"mcpServers":{"sample":{"type":"http","url":"http://127.0.0.1:4590/mcp"}}}'
NAVI_MCP_POLICY='{"sample":{"tools":["lookup"],"requireApproval":["lookup"],"toolSearch":true}}'
NAVI_DEFAULT_CAPABILITIES='{"mcp":["sample"]}'
```

旧数组格式继续生效，使用数组时留空 `NAVI_MCP_POLICY`。相同地址、凭据引用与权限映射到同一版本。导入仅支持 Streamable HTTP，不会下载仓库、运行安装命令或启动本地进程。配置需通过部署环境提供，网页只读。可选的 `headers` 只接受形如 `{"Authorization":"Bearer ${NAVI_MCP_TOKEN_SAMPLE}"}` 的环境变量引用，实际令牌通过对应变量单独注入。保留字面占位符，避免部署工具将它提前展开为明文。禁止其他请求头或协议。

在「能力中心 → MCP 服务」查看授权名单、加载方式与每个工具的审批要求。点击「测试连接」后可展开参数名和必填状态。认证、端点、网络、超时、握手、工具发现、工具缺失以及定义不兼容分别提示。诊断不显示服务地址、凭据、原始错误、工具描述或参数值。复用官方 MCP 客户端和实际执行时的校验流程，配置解析使用现有 Zod，无需引入注册中心或进程管理器。

## 按需加载和逐次确认

先启动 `pnpm mcp:example`，在 Agent Server 环境中配置以下两项。重启后新建会话，发送「使用 sample.lookup 查询 Navi 并概括结果」。

```sh
NAVI_MCP_SERVERS='[{"name":"sample","url":"http://127.0.0.1:4590/mcp","tools":["lookup"],"requireApproval":["lookup"],"toolSearch":true}]'
NAVI_DEFAULT_CAPABILITIES='{"mcp":["sample"]}'
```

- 两项策略可独立启用，均计入版本。省略时沿用原策略和版本。需要让旧策略失效时，应下线提供旧版本的节点。
- 任一绑定开启 `toolSearch` 后，整轮使用 Claude Agent SDK 的 ToolSearch 按需加载工具定义。模型仍能看到可用名称。服务端照常验证授权名单和输入结构。先确认模型端点支持工具引用。能力中心测试连接显示获准工具的名称、说明和输入结构组成的 JSON 字节数，实际输入 Token 以模型用量为准。
- `requireApproval` 必须是 `tools` 中不重复的子集。名单外的已授权工具无需确认。审批卡显示服务、工具和参数名，隐藏参数值，适用于可凭工具身份判断权限的场景。需要核对金额、收件人或目标路径等具体值的高风险工具应保持禁用。
- 当前会话所有者可允许一次或拒绝。刷新可恢复等待中的卡片，多端仅接受首个决定。匿名本地模式下所有浏览器共享同一身份。执行实例等待 120 秒后跳过本次调用，模型可继续回答。独立的 Run 空闲和总时限仍生效。执行实例退出、停止任务后未使用的许可失效。已发出的远端请求无法保证撤销。
- 决定写入 PostgreSQL，当前租约持有者向原实例投递。MCP 桥在发送前核对工具、SDK 调用 ID 和完整参数，并消耗单次许可。审批记录不保存参数值。

支持扁平对象参数、字符串、数字、布尔值、字符串枚举和这些基础类型的数组。发现阶段总计 15 秒，单次调用 60 秒，响应最多 1 MiB，文本结果截断至 8192 个 UTF-16 代码单元。超时后外部操作可能已经生效，重试前先核实。

## 工具定义与 Harness 注册

[工具定义](../apps/agent-server/src/tools/definition.ts)由名称、说明、Zod 参数和 invoke 组成。文件暂存、Bash、项目草稿、历史查询及外部 MCP 都返回工具组。工具状态按执行创建，禁止跨 Run 共享审批许可、暂存文件或草稿。

1. 新工具用 defineTool 声明参数并返回文本结果。通过 invoke 进入时会校验输入和调用前取消状态。执行中断仍由具体实现处理，长操作需接收 Run 的取消信号。
2. Harness 按授权选择工具组，并将内部名称映射到模型接口。[Claude 注册器](../apps/agent-server/src/harness/claude/tools.ts)把 navi.save_file 映射为 `mcp__navi__save_file`，从 SDK 元数据提取 callId 和取消信号。重复注册会失败。Bash 缺少调用 ID 时不猜测文件变更对应的步骤。
3. 需要确认的 MCP 工具可被发现，不能加入自动允许列表。适配器取得本次批准后才发放许可。[MCP 桥接](../apps/agent-server/src/capabilities/mcp.ts)在远端调用前核对调用 ID、工具和参数，并消费许可。无法提供可信调用 ID 的适配器不能调用受保护工具。
4. 新适配器先跑[直接调用测试](../tests/unit/tool-registration.test.ts)和[审批用例](../tests/unit/mcp.test.ts)，再核对模型请求中的名称、参数、批准及拒绝结果。现有 Claude SDK 验证见[实例集成测试](../tests/integration/agents.test.ts)。

## 开源参考与后续分发

界面参考 [LibreChat SkillsView](https://github.com/danny-avila/LibreChat/blob/f445c04b73675af84b80c66b4fa9c62a919620a8/client/src/components/Skills/layouts/SkillsView.tsx) 的侧栏入口和 [OpenCode MCP 对话框](https://github.com/anomalyco/opencode/blob/8d3fd1b49fa0bb8104e7e36d9cb8fdb79dac12dc/packages/tui/src/component/dialog-mcp.tsx) 的连接状态区分。直接复用项目现有的 React 按钮、原生对话框、图标和 PostgreSQL 步骤记录。未引入独立管理服务。

M08.3 评估了 [Vercel Skills](https://github.com/vercel-labs/skills) 1.12.2 源码中的 `src/api/resolve.ts`、`src/api/types.ts` 和 `src/security/commit-policy.ts`。借鉴先解析来源、固定提交再发布的流程。当前只需单个文件，直接复用平台已有的 GitHub 请求、YAML 校验和 PostgreSQL 迁移机制。只请求 `api.github.com`，禁止重定向与凭据转发，限制响应和解码后的内容大小。拒绝动态命令、执行配置、隐藏方向控制符和明显的私钥头。依赖脚本、额外资源或不支持的前置字段的技能可能无法安装或不能完整工作。未引入远程 CLI、仓库写入或后台自动更新。
