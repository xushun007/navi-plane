# 给 Agent 绑定 Skill 和 MCP

[Agent 注册与版本绑定](agents.md) · [本地评审技能](../skills/review-guide/SKILL.md) · [示例 MCP 服务](../apps/agent-server/src/examples/mcp.ts)

通用助手与自定义 Agent 共用服务端能力注册表，各自声明允许使用的 Skill 和 MCP 服务。默认不授权任何扩展。在「高级设置」或会话执行详情查看绑定名称、工具和版本。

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

需要 Bearer 凭据时在服务定义增加 `"tokenEnv":"NAVI_MCP_TOKEN_DOCS"`，将同名变量通过 Agent Server 环境注入。Compose 需显式为对应服务传入该变量。工具从 Agent Server 发出请求，独立于云沙箱网络限制。只配置可信地址和最小权限凭据，优先使用只读工具。当前没有逐次确认弹窗。工具参数会发送给服务，文本结果会进入模型上下文，执行步骤只记录调用名和状态。

支持扁平对象参数、字符串、数字、布尔值、字符串枚举和这些基础类型的数组。发现阶段总计 15 秒，单次调用 60 秒，响应最多 1 MiB，文本结果截断至 8192 个 UTF-16 代码单元。超时后外部操作可能已经生效，重试前先核实。
