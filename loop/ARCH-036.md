# ARCH-036 · 升级后能否继续对话，切换后任务能否按时执行

2026-12-30 · 本地 main `84999d3` · [上轮工作区验收](ARCHITECTURE.md#arch-035) · [部署边界](ARCH-034.md)

**保留现有模块和 Codex App Server。优先补齐版本兼容验证，然后让用户在切换工作区前看见受影响的定时任务。** 当前仍适合受信任的小团队单控制面试用。混合版本发布、跨主机扩容、向互不信任的账号开放分别有独立的验收条件。

## P0 · 混合版本发布和回滚

[Codex 适配器](../apps/agent-server/src/harness/codex/codex.ts#L227-L237)在收到 `turn/started` 后发出 `modelPhase: "active"`。[内部协议](../packages/protocol/src/internal.ts)仍声明 `workspace-v7-shared`，但[公开上下文](../packages/protocol/src/public.ts#L242-L266)严格校验字段。新增可选字段允许新端读旧数据，反向读取会失败。

用 `a848ba3` 与 `84999d3` 的真实 Zod 解析器交叉验证。前者的协议目录与本地 origin/main `9b9238f` 相同。测试使用合法的空历史报告，仅改变一个字段。

| 输入 | 旧 agentEvent | 新 agentEvent | 旧 run |
| --- | --- | --- | --- |
| 基础报告 | 通过 | 通过 | 通过 |
| 加入 modelPhase 为 active | 拒绝 | 通过 | 拒绝 |

两处拒绝均为 `context` 下的 `unrecognized_keys`。版本号无法提前识别这组不兼容。旧控制面在[接收事件](../apps/control-plane/src/modules/runs/agent-client.ts#L157)时才发现错误，此时模型可能已经开始执行。新控制面将报告[写入 runs.context](../apps/control-plane/src/infrastructure/postgres/progress.ts#L18-L23)，回滚后旧控制面[整批解析历史](../apps/control-plane/src/infrastructure/postgres/session-queries.ts#L29)时，一条新记录就可能影响整页。验证覆盖解析器，未模拟整套服务滚动升级。

- 当下按[升级顺序](../docs/codex.md)先更新所有控制面和 Web，再启用新版执行节点。新记录写入后，回滚目标须能读这些记录。
- 最小修复是给可回滚版本补上已知字段及用量可选项的读取支持，保持字段白名单。对仍不兼容的组合，在派发前拒绝。单改协议号无法解决历史读取。
- 验收覆盖旧节点接新控制面、新节点接旧控制面、旧页面刷新、写入后回滚读取。每组要么能完整读取，要么在执行前明确阻止，禁止因解析失败自动重放。

## P1 · 切换工作区对定时任务的影响

在独立 PostgreSQL 17 中通过存储层创建绑定会话 A 的定时任务，切换同一工作区到新会话 B，将到期时间推进至当前时刻，执行一次 `tickTask`。结果为 `WORKSPACE_INACTIVE`、`due_at=NULL`、执行次数 0。切回 A 再调度，仍为 0 次。

[调度器](../apps/control-plane/src/infrastructure/postgres/tasks.ts#L477-L499)保护了单写约束，也避免任务在另一个对话中运行。[任务中心](../apps/web/src/features/tasks/TaskBoard.tsx#L907)已有事后提示。用户容易遗漏的是切换时还没到期的任务。仅在原会话确有待调度任务时，显示数量、最近到期时间及到期后需手动启动的条件。普通浏览其他对话无需提示。

验收分两条路径。到期前切回 A，任务正常启动一次。到期时仍在 B，任务明确阻塞，切回后由用户启动一次。保持沙箱生命周期，不抢回工作区，不自动重放。

## 观察项 · 工作区所有权与存储

- 同一数据库实验中，A → B → A 后重放已完成的切换请求返回 `STALE_VERSION`。先在 A 生成请求 ID，往返后才首次提交该请求，仍可创建 C。[实现](../apps/control-plane/src/infrastructure/postgres/workspace-catalog.ts#L118-L131)保证当前会话匹配和请求幂等，无法识别期间发生过的切换。未观察到并发写入或文件丢失。若要拒绝过期页面的首次提交，可增加切换序号。
- 工作区已有稳定存储键，沙箱绑定和检查点仍随可写会话转交。[维护脚本](../scripts/workspace.ts#L101-L107)会跳过有切换记录的共享目录，保护其他会话的快照。先统计跳过目录的容量和增长，再决定是否按工作区追踪快照引用。暂缓大规模表迁移。

## 模块与同行对照

沿用 [ARCH-034 的官方资料](ARCH-034.md#3-主流-cloud-agent-对照)，本轮未重测同行产品。

| 参考 | 对当前基座的判断 |
| --- | --- |
| Codex Cloud、Claude Code on the web | 保持工具隔离并准确说明恢复范围。Codex 已上报阶段和实际用量，按角色恢复最多 16 轮、48 KiB 补充历史。CLI 0.180.0 的隔离工具要求临时线程，切换 SDK 尚无证据可解除该限制。下一轮用同一组中断、续聊、文件读取场景验证两引擎，分别核对用户看到的状态和实际模型输入 |
| Multica | 保留轻量 Project、可复用 Workspace、独立 Task 和已有 Task 与 Run 关联。用户主要需要知道工作区由谁写、任务何时可继续。暂不引入新的编排层 |
| Paperclip | 保持预算可核对。扩容前复验跨副本文件可读性、准入策略一致性。对外开放前验证停用账号的存量连接撤权。这些条件仍沿用 ARCH-034，单机不新增服务 |

上轮的全局派发锁内额度聚合、完整步骤数组重复写入仍需关注。本轮没有新的负载数据。优先看派发等待和断线补读字节数，再决定是否调整计费汇总或事件格式。

## 本轮证据范围

10 个 Vitest 文件、29 项通过。单元覆盖 architecture、harness-boundary、context、codex，集成覆盖 workspace-catalog、tasks、light-project、maintenance、runtime-admission、token-quota。上述版本及切换实验单独执行，未纳入这 29 项。未调用付费模型、创建云沙箱或运行 Compose。此前真实工作区验收和 [Codex 恢复限制](LESSIONS.md#lp-033-codex-在隔离线程中恢复历史)沿用已有记录。
