# M09 模型网关选型与验证

[模型配置](models.md) · [M08 发布验收](m08-acceptance.md) · [追踪](langfuse.md)

2026-12-26 初筛。V1 保留 Claude Agent SDK 直连。建议先在独立环境验证 agentgateway 的显式透传，再根据协议兼容性与费用治理需求决定是否引入。未切换主服务路由，未将任何候选网关接入真实凭据。

## 选择依据

Navi Plane 的现有上游是 DeepSeek 的 Anthropic 兼容接口。SDK 向基础地址追加 `/v1/messages`。开发环境已经依赖流式工具增量、ToolSearch、审批、Steering 和会话续接。第一个实验只改变传输路径，固定模型、推理强度与测试输入。若协议行为不一致，先查明转换发生的位置。

| 候选 | 源码依据 | 第一项验证 | 取舍 |
| --- | --- | --- | --- |
| agentgateway | [路由与路径替换](https://github.com/agentgateway/agentgateway/blob/86fef7a4034564027111ff532c3616bde0888550/crates/agentgateway/src/llm/mod.rs#L1509) · [透传说明](https://agentgateway.dev/docs/standalone/latest/documentation/llm/api-types/passthrough/) | 显式选择 passthrough，检查自定义前缀是否吞掉或重复 /v1 | 优先实验。可先验证原协议，须另测透传时能否准确计量和限额。 |
| LiteLLM | [Anthropic 路由](https://github.com/BerriAI/litellm/blob/295a1f19eb87dce950aa611153636f5eac16f797/litellm/proxy/pass_through_endpoints/llm_passthrough_endpoints.py#L1593) · [通用透传配置](https://docs.litellm.ai/docs/proxy/pass_through) | 检查上游基础路径、凭据替换、beta 头以及流式计费 | 若按用户预算和密钥治理优先，同步对比。部署前确认使用功能的许可与持久化依赖。 |
| Apache APISIX | [ai-proxy 插件](https://github.com/apache/apisix/blob/5ca06b2852c33ed7533a15748ae7285038ad00cc/apisix/plugins/ai-proxy.lua) · [插件说明](https://apisix.apache.org/docs/apisix/plugins/ai-proxy/) | 比较普通 HTTP 路由和 ai-proxy 解析请求体后的行为，验证流式缓冲与请求大小 | 已有 APISIX 集群时优先复用。单独引入前需衡量新增部署和插件管理成本。 |

以上是文档与固定提交的源码评估。候选的吞吐、开销、额度一致性和故障行为均待实测。

## 已完成的基线

在独立 worktree 使用已配置的真实 DeepSeek 端点运行 `NAVI_LIVE_PROVIDER=1 pnpm test:provider`。单次测试通过，用时 11.84 秒。[测试](../tests/provider/live.test.ts)要求首轮多个流式增量，次轮从 SDK 恢复上下文并将随机标记精确写入 code.txt。用时仅用于复现本轮验证，不作为延迟目标。另见[多实例与工具审批集成测试](../tests/integration/agents.test.ts)。

## 网关准入

1. 先用 [Messages 测试服务](../tests/fixtures/messages.ts)和虚拟凭据。对比方法、路径、查询串、anthropic-version、beta 头、模型 ID、推理设置、工具定义和工具引用。网关凭据不得发往上游，提供商凭据不得进入客户端。日志只留分类和指标。
2. 覆盖逐块文本、工具 JSON 增量、错误事件、停止序列和输入、输出、缓存读写用量。验证模型能搜索工具，拒绝或停止后远端无调用，确认后只调用一次。关闭连接时检查上游是否停止。
3. 注入 429、5xx、首字节前断连、部分输出后断连、工具已执行后断连。初始关闭网关重试和自动切换，统计 SDK 和上游实际请求次数。不能重放部分输出、工具或整个 Run。断连后保持已确认的工作区检查点。
4. 把网关作为独立 Agent Server 的模型端点，使用专用测试身份、数据库、目录和端口。运行同一真实模型基线并比较首字延迟、总耗时、缓存和费用。按 Run 关联 Langfuse，核对模型计费未被重复记账。测试并发预算、拒绝超额请求和不同用户的凭据隔离。
5. 只对新建测试会话开放。基础地址参与目标版本计算，需保留原直连节点为已有会话服务。回退时停止向候选路由分配新会话，保留已绑定会话所需节点，禁止静默改写版本或重发请求。
