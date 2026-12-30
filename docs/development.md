# 本地开发与测试

[项目首页](../README.md) · [文档导航](README.md)

已有旧环境请先阅读[新库与工作卷重建说明](workspace.md#升级与恢复)。本版不导入旧会话。

## 会话地址

空白会话使用 `/`。首条消息提交成功后，地址变为 `/c/<会话 UUID>`。单独部署静态资源时，需将 `/dashboard`、`/dashboard/` 和 `/c/*` 的页面请求回退到 `index.html`，并保留 `/v1/` 的 API 代理。

## 从源码启动

在仓库根目录运行命令。准备 Node.js 24+、pnpm 11.16.0 和 PostgreSQL 17，确保终端能找到 `initdb` 和 `pg_ctl`。

```sh
pnpm install --frozen-lockfile
sh local-db.sh
pnpm dev
```

打开 [Web](http://127.0.0.1:4173)。单实例模式使用 4311 端口运行控制面，4312 端口运行 Agent Server。要启用第二个实例，按 Ctrl+C 停止应用，改用 [双实例启动命令](scheduling.md)。

[数据库脚本](../local-db.sh) 在本机 55437 端口启动 PostgreSQL，使用 trust 认证。停止应用后数据库仍会运行。需要停止时执行 `pg_ctl -D .local/db stop`。

已有专用空数据库时，可跳过脚本，先在终端导出 `DATABASE_URL`。控制面启动时会执行 [数据库迁移](../apps/control-plane/src/infrastructure/postgres/migrations/) 并领取队列任务，请使用独立开发库。

### 固定本地开发环境

`pnpm dev` 和 `pnpm dev:pool` 可从仓库根目录的 `.local/` 读取以下可选配置。目录已被 Git 忽略。没有对应文件时沿用默认值。终端已导出的变量优先，切换前请确认数据库、工作区和产物目录属于同一套环境。

| 文件 | 用途 |
| --- | --- |
| `.local/control.env` | 控制面的 `DATABASE_URL` 和 `NAVI_ARTIFACT_DIR` |
| `.local/agent.env` | 所有执行实例共用的 `NAVI_DATA_DIR` |
| `.local/replica.env` | 第二个执行实例的差异配置，如 `NAVI_DEFAULT_SANDBOX=false`，用于兼容绑定了无沙箱模型的会话 |

文件采用每行一个 `变量名=值` 的格式。数据目录请填写实际的绝对路径。第二个实例先加载 `agent.env`，再加载 `replica.env`，两者必须使用同一工作目录。模型认证仍按[模型接入指南](models.md)配置。备份时一并保存本地配置。维护脚本、数据库迁移和 Compose 不读取这些开发启动文件。

## Docker Compose

[Compose 配置](../compose.yaml) 启动 PostgreSQL、控制面、两个 Agent Server 和 Web。先停止占用 4173 端口的本地 Web 服务。

```sh
docker compose up -d --build
docker compose ps
docker compose logs -f control agent agent-b
```

按 Ctrl+C 退出日志查看，运行 `docker compose down` 停止服务并保留命名卷。升级前先停止旧控制面，再一起更新控制面与 Agent Server。

## 数据与备份

| 数据 | 源码启动 | Compose |
| --- | --- | --- |
| PostgreSQL 会话、消息、文件元数据和事件 | `.local/db` 或指定数据库 | `pgdata` 卷 |
| 附件、产物及手工版本内容 | `apps/control-plane/.local/artifacts` 或 `NAVI_ARTIFACT_DIR` | `artifacts` 卷 |
| SDK 会话记录和工作区 | `apps/agent-server/.local/sessions/<sessionId>` | `sdkdata` 卷 |

备份或迁移时先等待执行结束，停止应用写入，再一起保留数据库、文件目录和 SDK 数据。单独恢复数据库可以读取历史消息，但可能无法续接 SDK 会话。两种启动方式默认使用各自的存储。会话、文件和 SDK 历史以明文保存在本机，仅适用于受信任的单用户环境。

### 数据库迁移版本

控制面启动时先获取 PostgreSQL 事务级 advisory lock，再核对 `navi_schema_migrations`。空库和未记录版本的兼容 Workspace v1 库首次运行 [001.sql](../apps/control-plane/src/infrastructure/postgres/migrations/001.sql)，保留原有兼容检查、数据升级和隔离记录转换。仍使用内联产物的库需先完成下节的离线转换。升级前备份并停止旧控制面，旧版本不会检查迁移记录。

在[迁移目录](../apps/control-plane/src/infrastructure/postgres/migrations/)中，`002.sql` 创建技能偏好表，已有偏好会保留。`003.sql` 保存个人技能版本，`004.sql` 记录 HTTP 事件。后续按序追加新的编号文件。使用 UTF-8 和 LF 换行。已应用脚本保持原样，包括注释。迁移由启动事务统一提交，不在文件内写事务控制语句，也不使用需要在事务外执行的命令。多个控制面同时启动时，后到者取得锁后读取最新版本并跳过已完成脚本。

核对数据库已应用的版本和时间可运行以下只读查询。

```sql
SELECT version, checksum, applied_at
FROM navi_schema_migrations
ORDER BY version
```

若历史缺号、校验值不匹配或数据库版本高于部署包，启动会失败。先核对部署包和备份，恢复原脚本，不要手工改写版本记录。待执行脚本失败会回滚整批变更。已在其他环境应用的脚本应通过后续版本修正。程序不自动降级，回退时应同时恢复相互匹配的程序、数据库和工作区备份。

### 转换仍含 run_files.data 的工作区 v1 数据库

控制面拒绝直接打开仍含内联文件的数据库。已采用工作区 v1 的环境，先停止写入，确认没有 RUNNING 任务，备份并恢复到独立数据库副本。检查可用磁盘空间，保留原库和工作卷。更早的会话结构参见[升级与恢复](workspace.md#升级与恢复)。

在源码根目录将 `DATABASE_URL` 安全设置为**副本**地址，指定父目录已存在的全新绝对路径，执行一次转换。脚本会排他锁表，校验历史清单，分批写出和回读文件，全部通过后在副本中删除 data 列。脚本无法判断指定地址是否为副本。

```sh
export NAVI_ARTIFACT_DIR="$PWD/.local/artifacts-v1"
pnpm artifacts:migrate --offline-copy
```

失败时数据库事务回滚，已写文件可能保留，核查后换新目录再试。成功后使用同一个数据库和文件目录启动所有控制面，核对下载、历史版本和续聊。Compose 部署须将导出的会话子目录放在控制面卷的 artifacts 子目录中，确保 node 用户可读写。回滚须恢复原代码和配套备份。变更后产生的新数据不会自动同步到原库。

## 检查

日常开发先执行 `pnpm lint`、`pnpm test` 和 `pnpm build`。按改动范围选择以下专项检查。数据库测试只使用独立的 `NAVI_TEST_DATABASE_URL`，请勿指向开发库或生产库。

| 要验证的内容 | 命令 | 准备工作与结果 |
| --- | --- | --- |
| 调度、中断恢复与账号撤权 | `pnpm test:reliability` | [隔离测试库与故障场景](reliability.md) |
| 单账号调度基线 | `pnpm test:load` | [24 个并发请求](reliability.md#调度基线) |
| 多账号突发请求 | `pnpm test:capacity` | [8、24、48 并发对照](reliability.md#调度基线) |
| 生产模式的 HTTPS 入口 | `pnpm test:production` | [先构建 Web，准备 OpenSSL 和带密码的专用库](production.md#发布验收) |
| 真实模型调用 | `pnpm test:provider` | [显式启用并配置凭据，可能产生费用](models.md#真实模型自动验收) |

- `pnpm lint` 检查格式、导入和代码规范，`pnpm format` 统一格式。
- `pnpm build` 检查各包与测试的类型，构建 Web。后端用 tsx 运行源码。
- `pnpm test` 运行 Vitest，使用本地 Messages 服务验证真实 SDK 流式输出与第二轮历史，无需密钥。
- 设置 NAVI_TEST_DATABASE_URL 指向专用空 PostgreSQL 测试库，运行 `pnpm test:pool`。测试会写库并领取队列任务，验证多控制面容量竞争、强杀实例后 SDK 续接、全池离线与恢复、SSE 跨页回放和事务回滚。使用本地 Messages 服务。
- 启动应用后运行 `pnpm e2e`。Playwright 使用本机 Chrome，验证分段输出、执行中及结束后刷新、停止、幂等和并发冲突。另有桌面和窄屏回归测试覆盖思考区、排版和复制。测试会在当前库创建演示会话，可通过 NAVI_E2E_URL 指定独立测试服务。

### 运行数据库集成测试

`pnpm test:pool` 必须提供 NAVI_TEST_DATABASE_URL。仅设置 DATABASE_URL 会在收集用例前报错。单元和数据库测试均跳过 .local 下的缓存副本。

本地数据库脚本已启动时，可用以下命令创建专用测试库。只需在首次运行时建库。

```sh
createdb -h 127.0.0.1 -p 55437 -U navi navi_test
NAVI_TEST_DATABASE_URL=postgres://navi@127.0.0.1:55437/navi_test pnpm test:pool
```

## 启动排查

| 现象 | 检查方法 |
| --- | --- |
| 4173 端口已占用 | 确认源码启动和 Compose 没有同时运行 |
| 控制面连不上 PostgreSQL | 源码模式查看 `.local/postgres.log` 并确认 `DATABASE_URL`。Compose 模式查看 `docker compose logs db` |
| 页面可打开但没有模型 | 核对 [模型配置](models.md)，再查看 [实例健康状态](http://127.0.0.1:4173/v1/runtimes) |

## 执行并发与排队

所有 Control Plane 实例使用相同的环境变量，进程变量优先于根目录 `.env`。修改后同步重启控制面。新建数据库对象由迁移 020 创建。

| 变量 | 作用 | 默认 |
| --- | --- | --- |
| `RUN_GLOBAL_CONCURRENCY` | 共享同一数据库的所有账号合计占用上限 | 0 |
| `RUN_OWNER_CONCURRENCY` | 每个租户与用户组合的独立上限 | 0 |

仅接受非负整数。0 关闭对应的附加限制，工作进程和 Agent 节点原有容量仍生效。例如有四个执行名额时可设为 4 和 2，避免一个账号独占全部名额。已有运行不会被强制终止。这些设置不会拒绝新提交，也不提供费用硬上限。

调度器在可领取的账号间按最近领取顺序轮转，同一账号按提交时间和 Run ID 排序。预检期间预留名额，节点不可用而退回队列时立即释放。已派发的 Run 在结束或失联被判中断后释放。轮转保证的是领取机会，实际开始时间还受实例容量、工作区可读性和探测耗时影响。排队截止沿用 180 秒，超时失败后不自动重放。

任务中心 → 执行记录展示当前账号的准备、执行和排队数。非历史页的 `GET /v1/executions` 在有记录时附带 `resources`。准备和执行共同计入并发。平台只返回全局是否已满，不返回其他账号的用量。等待时间按提交时间计算，页面刷新之间状态可能有延迟。

## 每日 Token 配额

默认关闭。所有控制面必须使用相同配置，启用与切换策略时先排空旧实例再统一重启。只统计启用期间派发的 Run。示例配置如下。

```dotenv
RUN_OWNER_DAILY_TOKENS=200000
RUN_TENANT_DAILY_TOKENS=1000000
RUN_TOKEN_RESERVATION=20000
```

两个上限分别按租户内的账号、整个租户计算，0 关闭对应限制。启用任一上限时，每次派发的预留必须大于 0 且不超过任一启用的上限。按数据库 UTC 派发日归属，跨日执行计入开始派发的那天。每天北京时间 08:00 开始新窗口。

- 所有进入 Run 调度的请求共享配额，包括对话和 Task。调度器在同一派发锁下核对并预留。额度不足返回失败原因 `token_quota`，不会发给 Agent Server。未获授权的 Run 不占用额度。
- 成功后按输入、输出、缓存读取与写入合计结算。执行器明确拒绝启动时释放。取消、中断、缺少用量或终态分项低于流式用量时，按预留与已知分项最大值之和两者中较大者保留，等待人工核对。
- 按典型长请求设置预留。单次执行内 SDK 可以多次请求模型，实际用量仍可能高于预留，超额会影响本日后续派发。供应商账单以其计费记录为准。Task 自身的预算仍独立生效。

数据库管理员可用迁移 023 提供的只读视图检查未确认项。视图沿用 Run 的终态和用量，重复查询不会再扣费。核对时保留原始执行记录。

```sql
SELECT quota_day, tenant_id, owner_id, id, token_reservation, charged
FROM run_token_charges
WHERE state = 'unconfirmed' AND quota_day = (now() AT TIME ZONE 'UTC')::date;
```

[回归用例](../tests/integration/token-quota.test.ts)覆盖双控制面竞争、跨租户隔离、终态重复提交和未知用量。
