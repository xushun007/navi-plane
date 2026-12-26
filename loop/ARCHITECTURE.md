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

### 2026-12-26 执行可靠性复核

基于 `ad33a07`，在独立工作区整合至 `f03ce3b`。部署和恢复步骤见[调度文档](../docs/scheduling.md#云沙箱停止未确认)。

- [ADR-007](ADR.md#adr-007) 由 PostgreSQL 在取得行锁后校验 Run 写入资格（`2b9bcc3`）。替换存储时须复现等待跨越租约到期的测试，并保持先锁 Session、再锁 Run 的顺序。
- [ADR-008](ADR.md#adr-008) 将 Run、终端和服务的写入占用与短期管理预约分开（`cbad513`、`1e9cab8`、`423285e`、`047b9fe`）。替换沙箱提供方须能区分进程退出和连接断开，按实例核实状态。无法确认时隔离写入，禁止自动重放。
- 211 项单测、46 项隔离 PostgreSQL 集成测试、78 项 Chrome 测试通过。最后调整断连后的状态提示后，另复测 14 项终端与沙箱测试及 11 项浏览器测试。SDK 使用本地服务替身，未验证真实云端和付费模型。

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

### 2026-12-26 派发与执行边界

[ADR-011](ADR.md#adr-011) 将 HTTP、NDJSON 和拒绝回执校验移入 [Agent 客户端](../apps/control-plane/src/modules/runs/agent-client.ts)。执行编排仍负责租约、超时和事件持久化。替换传输层须保留明确未启动、事件流、结果未知三种处理路径。进程排空和隔离 PostgreSQL 测试覆盖正常执行、拒绝、错误回执和失租。

### 2026-12-26 数据库启动边界

[ADR-012](ADR.md#adr-012) 将迁移执行与版本核对从 Store 提取出来。控制面只有在全部迁移成功后才能接收请求和领取任务。回归见 [schema-migrations.test.ts](../tests/integration/schema-migrations.test.ts)。

本轮在 `eed57ff` 基线上验证 ADR-011 和 ADR-012。Lint、类型检查、构建、212 项单测、51 项隔离 PostgreSQL 集成测试和 80 项浏览器测试通过。使用本地服务和测试数据，未执行真实云端、付费模型或 Docker Compose 部署验收。

## 候选演进顺序

以下均为建议，按当前里程碑和可靠性问题调整。缺陷的优先级及修复状态由 loop 目录下的问题清单维护。

| 顺序 | 当前耦合 | 最小改动 | 如何证明可替换 |
| --- | --- | --- | --- |
| 1 | [派发事务](../apps/control-plane/src/infrastructure/postgres/store.ts#L153) 同时计算负载和授予许可 | 将候选排序提取为纯函数，事务内使用当次负载并复核截止时间 | 换排序策略无需改 SQL。双控制面争抢最后一个槽位仍只有一次授权 |
| 2 | [Store](../apps/control-plane/src/infrastructure/postgres/store.ts) 混合输入组装、产物版本和状态写入 | 先分离只读查询，再按提交、检查点、完成划分事务入口 | 隔离 PostgreSQL 并发测试覆盖锁序、旧执行者、回滚。事件回放结果与公开快照一致 |
| 3 | [Runner](../apps/agent-server/src/execution/runner.ts) 按目标是否为空选择 Claude 或 Fake，工具直接依赖 SDK | 统一执行事件和取消语义，隔离工具执行与 SDK 注册 | 两种实现运行同一套基础契约测试。新增测试 Harness 不修改 Run 状态机 |
| 4 | [Web](../apps/web/src/features/chat/Chat.tsx) 写死 SDK 名称 | 从公开能力描述读取名称和支持的工具 | 更换 Harness 无需修改聊天组件。公开事件不包含恢复正文、凭据或内部路径 |

## 如何更新本页

1. 评审时注明代码基线、观察到的耦合和影响范围。涉及取舍、迁移或跨模块契约的变化，在 [ADR.md](ADR.md) 记录理由。
2. 实施时一次验证一个边界。修改调度、租约、取消或恢复前先读可靠性红线，关注提交、检查点和完成路径的锁顺序。
3. 验收后更新基线和相关行，附实现提交、测试证据及未验证范围。涉及模型上下文时比对实际模型输入、持久化记录与用户界面。Fake 测试和真实 SDK 验证分开记录。
4. 已完成的行为同步到 [模块文档](../docs/README.md)。决策被替代时保留旧记录及后继编号，方便追溯。
