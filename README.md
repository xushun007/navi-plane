# Navi Plane

M1 本地原型。打开 http://127.0.0.1:4173 ，点击「计算 24 × 7」。页面自动创建会话，分段显示 `24 × 7 = 168` 和执行耗时。可刷新、切换历史、继续发送或停止正在输出的回复。点击「执行详情」查看 Session ID 和 Run ID。

## 本地开发

使用 Node.js 24+、pnpm 11.16、PostgreSQL 17。需要在 PATH 中提供 initdb 和 pg_ctl。

```sh
pnpm install --frozen-lockfile
sh local-db.sh
pnpm dev
```

开发数据库位于 .local/db，仅监听本机 55437，使用 trust 认证。只适合受信任的单用户开发机。按 Ctrl+C 结束应用，运行 `pg_ctl -D .local/db stop` 停止数据库。也可跳过脚本，导出 DATABASE_URL 指向独立的空测试库。不要使用业务库，控制面启动会初始化表并将未完成的 Run 标为失败。

也可单独使用 `docker compose up --build`，访问相同地址。Compose 使用独立数据卷，默认值见 .env.example。两种方式不能同时占用同一 Web 端口。

## 结构与契约

```text
apps/web (assistant-ui + React + Vite)
  └─ REST / SSE → apps/control-plane (Fastify)
                    ├─ Drizzle → PostgreSQL
                    └─ POST /execute → apps/agent-server (Fastify + Fake Harness)
```

各工作区继承 tsconfig.base.json，使用严格类型检查。共享 Zod 契约在 packages/protocol。Web 用 ExternalStoreRuntime 将服务端快照转换为消息。数据库初始化脚本在 apps/control-plane/src/001.sql。

| 接口 | 用途 |
| --- | --- |
| GET / POST /v1/sessions | 列出或创建会话 |
| GET /v1/sessions/:id/runs | 查询历史和当前状态 |
| POST /v1/sessions/:id/runs | 发送 `{"text":"计算 24 × 7"}`，请求头 Idempotency-Key 为 UUID |
| GET /v1/runs/:id/events | SSE 推送带序号的最新 Run 快照 |
| POST /v1/runs/:id/cancel | 停止当前 Run，保留已有输出 |

提交事务锁定会话，重复键且内容一致时返回已有 Run。部分唯一索引限制同一会话只有一个 RUNNING，冲突返回 409。终态更新只接受 RUNNING。断开 SSE 不影响执行。

## 检查

- `pnpm lint` 检查格式、导入和代码规范，`pnpm format` 统一格式。
- `pnpm build` 检查各包与测试的类型，构建 Web。后端用 tsx 运行源码。
- `pnpm test` 运行 Vitest。
- 启动应用后运行 `pnpm e2e`。Playwright 使用本机 Chrome，验证分段输出、执行中及结束后刷新、停止、幂等和并发冲突。测试会在当前库创建演示会话。

## 边界

仅支持一个控制面和一个 Agent Server。Agent Server 计算简单整数加减乘法、反转文本、问候或回显。控制面分段写入结果并推送快照。停止仅中止后续输出。未接 Claude SDK、工具或模型上下文。演示数据明文保存，未做用户鉴权，请勿输入敏感内容或对外开放。后续 M2 接入真实 SDK，M3 再验证多实例、租约和逐事件重放。
