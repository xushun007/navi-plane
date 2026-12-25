# NaviPlane 架构演进

[架构决策记录](ADR.md) · [现有模块与执行链路](../docs/README.md) · [需求与里程碑](../enterprise-agent-infra-requirements.md) · [可靠性红线](../LESSIONS.md)

本页用于架构评审和选择下一步改动。每轮评审回答三个问题：哪些边界已经稳定？替换一个实现会影响哪些模块？下一步用什么测试证明耦合已经解除？

## 当前基线

2026-12-25，目录调整 `26efd26`，能力匹配 `b28b2ec`。V1 保留 Web、Control Plane、Agent Server 三个应用及 PostgreSQL。优先在应用内部明确职责，沿用现有部署方式。依据见 [ADR-001](ADR.md#adr-001)。

| 交互 | 谁负责 | 替换实现时必须保持的行为 |
| --- | --- | --- |
| Web → Control Plane | Web 提交请求并消费 REST/SSE，控制面确认提交并提供历史 | 未收到响应时可查询原提交。断线不取消 Run，重连按已应用的序号恢复 |
| Control Plane → PostgreSQL | 控制面编排，数据库事务决定执行授权与结果发布 | 同一 Session 至多一个活跃 Run。过期租约或旧执行代次不能发布结果 |
| Control Plane → Agent Server | 控制面选择实例并派发，实例校验身份、容量与 Runtime ID，返回 NDJSON | 派发后失联按中断处理，不自动重放可能产生副作用的请求 |
| Agent Server → Harness 与工作区 | 实例运行工具并准备候选快照，控制面提交生效指针 | 已确认的工作文件独立于最终答复保留。恢复范围如实显示，不重跑命令 |

## ARCH-001

### 优先实施工程目录与协议分层

**第一阶段已完成 · [ADR-004](ADR.md#adr-004)**

- 保留三个应用入口，调整应用内部目录，更新测试、动态导入、Bash 子进程、环境配置、数据库迁移与维护脚本的相对路径。
- 浏览器只导入 [公开协议](../packages/protocol/src/public.ts) 和 [Run 事件](../packages/protocol/src/events.ts)。[执行协议](../packages/protocol/src/internal.ts) 留在服务端，原包入口继续兼容。
- [边界回归](../tests/unit/architecture.test.ts) 随 `pnpm test` 执行。变更模块归属时同步核对包导出、运行时资源和架构链接。

**2026-12-25 验收**　提交 `refactor(architecture): organize workspace modules and isolate protocol entry points`。Lint、类型检查和 Web 构建通过，构建保留大分包与第三方 use client 警告。111 项单测、32 项隔离 PostgreSQL 集成测试和 49 项 Playwright 测试通过。SDK 使用本地 Messages 测试服务，未调用真实模型供应商，未验证 Docker Compose。

## ARCH-002

**已完成 · [ADR-002](ADR.md#adr-002)**　默认模型的能力版本参与选择、会话绑定和派发。复现时两个同模型节点的 Bash 配置不同，旧 ref 相同。现以双节点 SDK 本地 Messages 请求核验真实工具列表，并覆盖注册顺序、节点离线、旧记录与浏览器选择。见[调度测试](../tests/unit/registry.test.ts)和[实例集成](../tests/integration/agents.test.ts)。

## ARCH-003

**已完成 · [ADR-003](ADR.md#adr-003)**　平台工作区版本、原生恢复引用、已确认的工作文件检查点分别管理。历史兼容策略已由 [ADR-005](ADR.md#adr-005) 修订。新版本使用 [Claude 适配器](../apps/agent-server/src/harness/claude/workspace.ts) 处理原生记录，只有有效租约的成功事务才能推进指针。升级前请阅读[备份与回滚](../docs/workspace.md#升级与恢复)。

**历史验收（ab72b5d，兼容策略调整前）**　Lint、类型检查和构建通过。116 项单测、34 项集成测试、49 项 Playwright 回归通过。覆盖旧快照续接、无原生历史、非 UUID 引用、跨实例恢复、过期写入和清理。SDK 使用本地 Messages 服务，未接入外部模型供应商，未执行 Docker Compose 或生产回滚演练。

## ARCH-004

**已完成 · [ADR-005](ADR.md#adr-005)**　移除旧会话指纹、目录和数据库转换路径。旧库拒绝启动，保留原数据。新部署使用独立空库与空工作卷，参见[重建说明](../docs/workspace.md#升级与恢复)。

**验收**　Lint、类型检查、构建、118 项单测、34 项集成测试和 49 项浏览器测试通过。对调整前的隔离库启动控制面，确认拒绝启动且 PostgreSQL 导出的结构和数据未改变。SDK 使用本地 Messages 服务，未验证外部供应商及 Compose。

## 运行授权与沙箱独占

**2026-12-25 · 基线 0bcaf3f**　[ADR-007](ADR.md#adr-007) 统一锁后校验，修复 LP-019。[ADR-008](ADR.md#adr-008) 将云端资源占用与短期租约分离，处理 LP-020 与 LP-021。详见[问题清单](ISSUES.md)和[升级与异常恢复](../docs/scheduling.md#云沙箱停止未确认)。

**验收**　Lint、类型检查、构建、184 项单测、45 项隔离数据库及本地集成测试和 68 项浏览器测试通过。并行全量检查时 3 项 Bash 单测超过默认 5 秒，单独重跑完整单测通过。未验证真实云实例、付费模型、Docker 或跨主机部署。

## ARCH-005

**已完成 · [ADR-009](ADR.md#adr-009)**　基线 `2804563`。控制面经 [storage.ts](../apps/control-plane/src/storage.ts) 访问持久化操作。修改某一条规则时，可按下表找到对应入口。

| 行为 | 规则或入口 | 持久化责任 |
| --- | --- | --- |
| 实例选择 | [scheduling.ts](../apps/control-plane/src/domain/scheduling.ts) | [leases.ts](../apps/control-plane/src/infrastructure/postgres/leases.ts) 在派发事务中读取负载，处理过期、满载与授权 |
| 提交与重试 | [submission.ts](../apps/control-plane/src/domain/submission.ts) | [提交事务](../apps/control-plane/src/infrastructure/postgres/submission.ts) 先核对历史回执，再检查占用与版本 |
| 模型输入 | [sources.ts](../apps/control-plane/src/domain/sources.ts) | [input.ts](../apps/control-plane/src/infrastructure/postgres/input.ts) 提供归属受限的文件读取和会话上下文 |
| 步骤与发布 | [guards.ts](../apps/control-plane/src/infrastructure/postgres/guards.ts) | [progress.ts](../apps/control-plane/src/infrastructure/postgres/progress.ts) 原子保存步骤和检查点，[completion.ts](../apps/control-plane/src/infrastructure/postgres/completion.ts) 原子提交结果和版本指针 |
| 沙箱与终端 | [sandbox.ts](../apps/control-plane/src/domain/sandbox.ts) | [沙箱操作](../apps/control-plane/src/infrastructure/postgres/sandbox.ts) 维护实例归属、占用令牌与续租 |

**验收**　对照基线，原 store.ts 与 sandbox.ts 的 93 个 SQL 模板内容和出现次数一致，数据库结构未变。Lint、类型检查、构建、190 项单测、45 项隔离 PostgreSQL 及本地集成测试、68 项浏览器测试通过。首次并行检查有 1 项 Bash 单测超时，按原配置单独重跑完整单测通过。未验证真实模型、云沙箱和 Docker 部署。

## 候选演进顺序

以下均为建议，按当前里程碑和可靠性问题调整。缺陷的优先级及修复状态由 loop 目录下的问题清单维护。

| 顺序 | 当前耦合 | 最小改动 | 如何证明可替换 |
| --- | --- | --- | --- |
| 1 | [执行编排](../apps/control-plane/src/modules/runs/execute.ts) 直接处理 HTTP 和 NDJSON | 提取 AgentClient，将传输错误映射为明确的执行结果 | 测试客户端和 HTTP 客户端复用正常完成、截断、取消、超大帧用例 |
| 2 | [Runner](../apps/agent-server/src/execution/runner.ts) 按目标是否为空选择 Claude 或 Fake，工具直接依赖 SDK | 统一执行事件和取消语义，隔离工具执行与 SDK 注册 | 两种实现运行同一套基础契约测试。新增测试 Harness 不修改 Run 状态机 |
| 3 | [Web](../apps/web/src/features/chat/Chat.tsx) 写死 SDK 名称 | 从公开能力描述读取名称和支持的工具 | 更换 Harness 无需修改聊天组件。公开事件不包含恢复正文、凭据或内部路径 |

## 如何更新本页

1. 评审时注明代码基线、观察到的耦合和影响范围。涉及取舍、迁移或跨模块契约的变化，在 [ADR.md](ADR.md) 记录理由。
2. 实施时一次验证一个边界。修改调度、租约、取消或恢复前先读可靠性红线，关注提交、检查点和完成路径的锁顺序。
3. 验收后更新基线和相关行，附实现提交、测试证据及未验证范围。涉及模型上下文时比对实际模型输入、持久化记录与用户界面。Fake 测试和真实 SDK 验证分开记录。
4. 已完成的行为同步到 [模块文档](../docs/README.md)。决策被替代时保留旧记录及后继编号，方便追溯。
