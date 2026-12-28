# 任务中心 · Task V2

「业务任务」只列出用户明确创建的 Task。一个 Task 可以没有会话和执行，也可以经过多轮执行和验收。普通聊天、HTTP 事件、并行执行和历史会话不会自动创建 Task。它们可以在「执行记录」中查看。

## 从目标到交付

1. 打开侧栏「任务中心 → 业务任务 → 新建任务」，填写目标、输入版本、预期交付物和验收标准。输入版本由创建者声明，例如报告所依据的提交 SHA。保存时不调用模型，也不启动沙箱。
2. 可选已有会话，沿用其上下文、执行目标与工作区。留空则在首次执行时按面板显示的默认目标新建会话。输入版本是交给执行者的说明，不能代替 Git 检出或实际版本核对。
3. 填写本轮指令并开始执行。系统把四项任务说明和本轮指令一起交给执行器。只有从任务发起的执行才加入该任务。同一会话里的其他消息会影响上下文，但不计入任务历史。执行期间可打开会话处理工具审批。
4. 成功执行后进入待验收。核对本轮答复、[验证报告](verification.md)和对应产物，在意见中写明证据。若需修改，退回并填写下一轮指令。退回意见保留在历史中，下一轮要落实的修改请写入指令。
5. 验收通过后锁定本次交付。决定与具体 Run 绑定，任务详情保留各轮指令、结果引用、意见和时间。交付不会推送代码、创建 PR 或通知外部人员。

| 任务状态 | 可以进行的操作 |
| --- | --- |
| 待执行 DRAFT | 首次执行、取消任务 |
| 执行中 RUNNING | 含排队阶段。可停止本轮执行 |
| 待处理 BLOCKED | 本轮失败、中断或被取消。核对副作用后可明确发起新一轮或取消任务 |
| 待验收 REVIEW | 通过并交付、退回修改 |
| 已退回 CHANGES | 再次执行、取消任务 |
| 已交付 DELIVERED、已取消 CANCELLED | 查看历史，不再接受新执行和新决定 |

## API 和升级

控制面启动执行 [010.sql](../apps/control-plane/src/infrastructure/postgres/migrations/010.sql)。旧版跨会话列表迁至 `GET /v1/executions?scope=all`，请同步升级 Web 和 API 客户端。列表支持 active、history 和 all 三种范围，下一页传入末条的 started 和 id，参数名为 before 和 id。

- `POST /v1/tasks` 提交 goal、inputVersion、deliverable、criteria 和可选 sessionId，返回 id。
- `GET /v1/tasks` 按创建顺序倒序显示本人任务，每页 30 条。more 为真时传入 before 为末条任务 UUID。
- `GET /v1/tasks/:id` 返回版本 revision、执行上下文 sessionId、可用时的 workspaceId 和倒序排列的 attempts。执行证据通过 `GET /v1/runs/:id` 读取。
- `POST /v1/tasks/:id/actions` 均传当前 revision。action 为 run 时提交 instruction，新会话可传 ref 选择 Agent，空目标为本地模拟执行。accept 或 reject 必须传最新成功执行的 runId 和 note。cancel 需要 note。运行中先使用 `POST /v1/runs/:id/cancel` 停止本轮并核对状态。
- 创建和变更请求必须传 UUID 格式的 Idempotency-Key。同一编号和请求体返回原回执，内容不同或版本过期返回 409。结果未知时先查询任务。动作在同一数据库事务中校验归属和版本、更新关联或决定并保存回执。接口不会自动重放命令。

## 本地回归

用隔离 PostgreSQL 执行 `tests/integration/tasks.test.ts`。如要验证浏览器到数据库的完整路径，请先启动使用独立测试库、无真实模型的本地 Fake Harness 环境，设置 NAVI_E2E_URL 和 NAVI_TASK_DEMO=1 后运行 `pnpm exec playwright test tests/e2e/tasks.spec.ts`。该用例会创建任务并执行两轮，默认跳过。
