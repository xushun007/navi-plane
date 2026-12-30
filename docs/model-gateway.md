# M09 模型网关选型与验证

[文档导航](README.md) · [模型配置](models.md) · [M08 发布验收](m08-acceptance.md) · [追踪](langfuse.md)

2026-12-26 在独立 worktree 验证了 agentgateway v1.8.1 的 passthrough 和 detect 模式，真实模型完成流式输出、SDK 续接和文件保存。V1 继续直连。网关仅用于显式启动的测试，费用治理和生产接入尚未验收。

## Codex 协议转换

2026-12-28 使用 agentgateway v1.8.1 显式配置 Responses 输入和原生 Anthropic 后端，收到 HTTP 400，错误为 unsupported conversion，上游零请求。该结论仅针对上述版本与路由。Codex 首期通过独立 [LiteLLM 配置](codex.md) 转换，已验证流式响应、文件工具和真实 DeepSeek 请求。Claude Agent SDK 路由保持原样。

## 选择依据

NaviPlane 的现有上游是 DeepSeek 的 Anthropic 兼容接口。SDK 向基础地址追加 `/v1/messages`。开发环境已经依赖流式工具增量、ToolSearch、审批、Steering 和会话续接。第一个实验只改变传输路径，固定模型、推理强度与测试输入。若协议行为不一致，先查明转换发生的位置。

| 候选 | 源码依据 | 第一项验证 | 取舍 |
| --- | --- | --- | --- |
| agentgateway | [路由与路径替换](https://github.com/agentgateway/agentgateway/blob/86fef7a4034564027111ff532c3616bde0888550/crates/agentgateway/src/llm/mod.rs#L1509) · [透传说明](https://agentgateway.dev/docs/standalone/latest/documentation/llm/api-types/passthrough/) | 显式选择 passthrough，检查自定义前缀是否吞掉或重复 /v1 | 优先实验。可先验证原协议，须另测透传时能否准确计量和限额。 |
| LiteLLM | [Anthropic 路由](https://github.com/BerriAI/litellm/blob/295a1f19eb87dce950aa611153636f5eac16f797/litellm/proxy/pass_through_endpoints/llm_passthrough_endpoints.py#L1593) · [通用透传配置](https://docs.litellm.ai/docs/proxy/pass_through) | 检查上游基础路径、凭据替换、beta 头以及流式计费 | 若按用户预算和密钥治理优先，同步对比。部署前确认使用功能的许可与持久化依赖。 |
| Apache APISIX | [ai-proxy 插件](https://github.com/apache/apisix/blob/5ca06b2852c33ed7533a15748ae7285038ad00cc/apisix/plugins/ai-proxy.lua) · [插件说明](https://apisix.apache.org/docs/apisix/plugins/ai-proxy/) | 比较普通 HTTP 路由和 ai-proxy 解析请求体后的行为，验证流式缓冲与请求大小 | 已有 APISIX 集群时优先复用。单独引入前需衡量新增部署和插件管理成本。 |

以上是文档与固定提交的源码评估。候选的吞吐、开销、额度一致性和故障行为均待实测。

## 已完成的基线

在独立 worktree 使用已配置的真实 DeepSeek 端点运行 `NAVI_LIVE_PROVIDER=1 pnpm test:provider`。单次测试通过，用时 11.84 秒。[测试](../tests/provider/live.test.ts)要求首轮多个流式增量，次轮从 SDK 恢复上下文并将随机标记精确写入 code.txt。用时仅用于复现本轮验证，不作为延迟目标。另见[多实例与工具审批集成测试](../tests/integration/agents.test.ts)。

## 复现实验

使用[官方 v1.8.1 发布包](https://github.com/agentgateway/agentgateway/releases/tag/v1.8.1)，按平台核对发布摘要。本次 macOS arm64 二进制的 SHA-256 为 `90351959e1d9ebf8f78eec915ea15100ef1d90eac2cbae5bb764e55aba5ce945`。将已验证的 `agentgateway` 加入 PATH 或将 `AGENTGATEWAY_BIN` 指向其绝对路径。

```sh
# 仅使用本地模拟模型和 MCP，无需任何真实凭据
pnpm test:gateway

# 可选，先在可信的单用户环境注入 MODEL_NAME、MODEL_BASE_URL、MODEL_API_KEY 和原推理强度
# 以下每条命令都会产生真实调用费用，按需选择
NAVI_LIVE_PROVIDER=1 NAVI_LIVE_GATEWAY=0 pnpm test:provider
NAVI_LIVE_PROVIDER=1 NAVI_LIVE_GATEWAY=1 pnpm test:provider
NAVI_LIVE_PROVIDER=1 NAVI_LIVE_GATEWAY=detect pnpm test:provider
```

[测试进程](../tests/gateway/agentgateway.ts)绑定 IPv4 回环地址和临时端口，只匹配携带随机测试密钥的 POST Messages 路径。真实上游仅接受 `https://opencode.ai/inference/anthropic` 和 `https://api.deepseek.com/anthropic`。保持路径前缀，改写 Host，移除 Authorization，替换 x-api-key。密钥通过子进程环境注入，禁用子进程日志输出。本机管理端口与环境变量仍须信任宿主机。该配置只用于临时测试。

| 验证 | 结果 |
| --- | --- |
| [HTTP 与 SSE](../tests/gateway/transport.test.ts) | 请求正文、查询串、版本与 beta 头保留。首个事件在上游结束前到达，停止序列、缓存读写字段和错误事件原样返回。429、503、首字节前断开、流中断开和客户端取消均只观察到一次上游请求，取消后上游连接关闭。 |
| [SDK 与 MCP](../tests/gateway/sdk.test.ts) | ToolSearch 后批准执行一次，拒绝和中断均零次。中断时直连和网关都可能向模型发送含 AbortError 的工具结果。 |
| 工具成功后断流 | 第三次请求收到 message_start 后断开，两组 SDK 都发起第四次请求，复用相同的工具结果。模拟输入用量从 30 增至 40，输出均为 18。MCP 只调用一次，尚未验证真实账单。 |
| 真实模型 | 通过 OpenCode 的 Anthropic 兼容端点访问 deepseek-v4.1-flash，passthrough 用时 12.30 秒，detect 用时 9.71 秒。验证包含跨轮随机标记与 code.txt 内容校验。单次结果不能用于估算网关开销。 |

## 治理验证与上线判断

**暂不切换主服务。** 后续评估采用 detect。两种模式均保留了测试中的 Messages 正文和 SSE。passthrough 没有在网关预算表中记录用量，超额请求仍能通过。detect 可识别 Anthropic 用量并拦截后续请求，但允许并发超额。

`pnpm test:gateway` 包含[治理回归](../tests/gateway/governance.test.ts)。测试使用真实网关、Claude Agent SDK 和 Langfuse SDK，模拟 Messages 上游与本地 OTLP 接收端。默认每个治理用例独占一个临时 SQLite 预算库，退出后清理。真实模型测试不启用预算库。未连接线上 Langfuse、业务数据库或供应商账单。

- **凭据和限流**。复用网关原生 apiKey 认证和 localRateLimit。显式设置 `apiKey.mode: strict`，缺少或使用无效凭据均返回 401，无法访问上游。[1.8.1 默认模式](https://github.com/agentgateway/agentgateway/blob/v1.8.1/crates/agentgateway/src/http/apikey.rs#L36-L46)允许缺少密钥的请求。按已认证的 `apiKey.name` 分桶，名称由配置提供。测试中所有请求均携带相同的自报用户头。Alice 并发发出四个请求，两个成功、两个返回 429，Bob 仍可访问。上游只收到替换后的服务凭据。此处验证单进程请求速率，未限制同时在途的请求数。
- **预算持久化**。复用原生 Tokens 预算和 Block 策略。用户预算为 10 时，首次响应使用 12，随后返回 429。正常重启后仍拒绝，另一用户独立结算。两条请求同时进入、随后结算时，两条均成功，合计 24。预算表以凭据区分用户，实验未覆盖换钥或崩溃。
- **对账范围**。每个实验运行一个 Run，用 session.id 和 runId 筛选 Langfuse 导出的模型观察记录，再与 SDK 终态和独占预算库增量比较。网关按密钥累计，不能直接推导共享密钥下多个并发 Run 的用量。

| 模拟场景 | SDK 总 Token | 网关记账 | Langfuse 导出 |
| --- | ---: | ---: | ---: |
| 工具调用与最终回答 | 30 | 30 | 30 |
| 两次响应各带缓存读 5、写 2 | 44 | 44 | 44 |
| 工具后收到 message_start 即断线，SDK 重试 | 40 | 30 | 30 |

断流时，SDK 汇总包含未完成请求的 10 个输入 Token。Langfuse 对该次请求标记 incomplete，只有两个完整响应带用量。网关也只计入完整响应。不能据此确定上游实际收费。后续需用供应商账单对照，验证正文部分输出后的恢复与工作区检查点。若必须保证费用上限，先验证支持调用前预留和结算的方案。

## 双实例共享预算

本机安装 PostgreSQL 17 并将 `initdb`、`pg_ctl` 和已验证的 agentgateway 加入 PATH 后，使用普通用户运行 `NAVI_GATEWAY_POSTGRES=1 pnpm test:gateway`。[双实例回归](../tests/gateway/postgres.test.ts)自动创建临时 PostgreSQL 集群，绑定回环地址，使用独立随机口令，结束后停库并删除临时目录。无需业务数据库连接。

两个网关共用相同的测试密钥和预算库。Alice 预算为 10，两节点各放行一个请求，测试上游等待两者都到达后再返回。两次均成功，共计 24。Bob 只在第一节点消耗 12，该节点立即拒绝下一次请求。数据库出现两笔累计用量 12 和 24 后，再等待一个刷新周期，第二节点也拒绝 Bob，上游共收到三次请求。

[1.8.1 的预算同步实现](https://github.com/agentgateway/agentgateway/blob/v1.8.1/crates/agentgateway/src/http/budget/database.rs#L77-L88)每 5 秒触发一次刷新。实验验证跨节点结算和刷新后的拒绝，未证明实时一致性。共享 PostgreSQL 无法消除并发超额，严格控费场景暂不灰度。

## 网关准入

1. 先用 [Messages 测试服务](../tests/fixtures/messages.ts)和虚拟凭据。对比方法、路径、查询串、anthropic-version、beta 头、模型 ID、推理设置、工具定义和工具引用。网关凭据不得发往上游，提供商凭据不得进入客户端。日志只留分类和指标。
2. 覆盖逐块文本、工具 JSON 增量、错误事件、停止序列和输入、输出、缓存读写用量。验证模型能搜索工具，拒绝或停止后远端无调用，确认后只调用一次。关闭连接时检查上游是否停止。
3. 注入 429、5xx、首字节前断连、部分输出后断连、工具已执行后断连。初始关闭网关重试和自动切换，统计 SDK 和上游实际请求次数。不能重放部分输出、工具或整个 Run。断连后保持已确认的工作区检查点。
4. 把网关作为独立 Agent Server 的模型端点，使用专用测试身份、数据库、目录和端口。运行同一真实模型基线并比较首字延迟、总耗时、缓存和费用。按 Run 关联 Langfuse，核对模型计费未被重复记账。测试并发预算、拒绝超额请求和不同用户的凭据隔离。
5. 只对新建测试会话开放。基础地址参与目标版本计算，需保留原直连节点为已有会话服务。回退时停止向候选路由分配新会话，保留已绑定会话所需节点，禁止静默改写版本或重发请求。

## 模型拒绝与故障回传

Claude 适配器仅在 SDK 终态失败时，根据结构化错误和 HTTP 状态区分访问、计费、限流、服务不可用和请求无效。未知原因保留 model。内部事件以可选 modelFailure 细分，旧控制面仍读取 model。不解析或展示供应商错误正文，不自动切换目标或重派 Run。SDK 自身可能追加请求，不能据此推断供应商仅计费一次。

[固定故障测试](../tests/gateway/failures.test.ts)使用已安装的 SDK 和本地 HTTP 上游，明确返回禁止重试的响应头，核对 401、402、429、503 的分类、请求数和脱敏。该测试不依赖云凭据。
