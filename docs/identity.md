# 本地开发认证

[文档导航](README.md) · [HTTP API](api.md)

默认使用单人模式，所有请求共享 `tenantId=local`、`ownerId=local`。服务只应绑定回环地址。HTTP Basic 不加密凭证，开发配置只适用于本机受信任的测试用户和数据。请勿对公网开放服务、提交 `.env` 或分享包含环境变量的日志和 Compose 展开结果。

## 身份模块边界

Control Plane 在[启动时](../apps/control-plane/src/identity/index.ts)创建一次[本地身份源](../apps/control-plane/src/identity/local.ts)。HTTP 登录与定时任务共用同一份账号快照。每个实例修改配置后都要重启。移除账号会阻止新的登录和后续定时任务准入，不能据此保证已经运行的命令立即停止。

[IdentityProvider](../apps/control-plane/src/identity/provider.ts) 负责认证、账号启用检查和可选的节点管理授权声明。HTTP 层校验认证结果，只向业务传递 `tenantId` 与 `ownerId`。凭据无效或账号停用返回 401，身份源抛出异常返回 503，两种情况都不会回退到单人身份。调度器在事务内同步检查账号，不能在此处发起远程请求。

资源归属、工具确认和执行授权仍由基座检查。未来由 navi-sdlc 集成公司能力，依赖方向见 [ADR-031](../loop/ADR.md#adr-031)。

## 授权边界

- [外部事件准入](../apps/control-plane/src/domain/authorization.ts)要求具名账号。`local` 租户可以交互执行任务，不能用 HTTP 事件触发自动化。HTTP 入口在解析事件和探测执行目标之前返回 403，直接调用提交函数也会拒绝。
- [资源归属](../apps/control-plane/src/infrastructure/postgres/guards.ts)在读取、修改或锁定资源的 SQL 中同时限定租户和用户。任务、工作区、个人技能和技能偏好共用这一条件。Run 和事件通过父会话判断归属。跨账号请求不透露资源是否存在。
- 账号启用、资源归属、定时任务授权和执行租约分别检查。拥有会话不能替代工具确认，也不授予执行器写入权限。

## 启用多用户

在仓库根目录的 `.env` 中设置一行 JSON。每个密码占位符都必须换成独立的随机密码，例如用 `openssl rand -hex 24` 分别生成。

```dotenv
NAVI_USERS='[{"username":"alice","password":"<密码A>","tenantId":"team","ownerId":"a"},{"username":"bob","password":"<密码B>","tenantId":"team","ownerId":"b"}]'
```

- 用户名和 `(tenantId, ownerId)` 组合分别唯一。三个标识符区分大小写，限 1–64 位，以英文字母或数字开头，其余可包含英文字母、数字、点、短横线和下划线。`local` 租户保留给单人模式。
- 密码去除首尾空白后至少 16 个字符，登录时按原值匹配。使用 UTF-8 编码。无效 JSON、空数组、重复身份和无效字段会阻止 Control Plane 启动。
- Control Plane 优先使用进程环境的 `NAVI_USERS`，未定义时才读取根目录 `.env`。显式设为 `NAVI_USERS=` 会关闭认证，即使文件中已有用户。改配置后重启服务。

还需为 **Control Plane 和所有 Agent Server** 配置同一个随机 `AGENT_TOKEN`，至少 16 个可打印的非空白 ASCII 字符。请使用单独生成的服务令牌，不与用户密码共用。

- 本地运行时服务只从进程环境读取 `AGENT_TOKEN`。在同一个终端执行以下命令启动全部进程。若分开启动，请向各进程提供同一个值。
- Docker Compose 会将根目录 `.env` 的 `AGENT_TOKEN` 传给两类服务，`NAVI_USERS` 仅传给 Control Plane。替换默认令牌后执行 `docker compose up --build`。

```sh
export AGENT_TOKEN="$(openssl rand -hex 32)"
pnpm dev:pool
```

## 验证与切换

打开 <http://127.0.0.1:4173/v1/sessions>，在浏览器 Basic 提示框中登录，然后访问同一来源的首页。用另一个浏览器配置文件验证第二个用户。浏览器可能记住凭证，切换身份请使用独立配置文件。命令行可让 curl 交互式读取密码。

```sh
curl -i http://127.0.0.1:4173/v1/sessions
curl -i -u alice http://127.0.0.1:4173/v1/sessions
```

第一次请求应返回 401 和 Basic 认证提示，第二次输入正确密码后应返回 200。认证覆盖所有 Control Plane 路由，包括 SSE 和文件下载。响应带有 `no-store`。浏览器跨来源写入返回 403，请从同一来源调用 API，并保留代理请求的 Host 和协议。命令行可省略 Origin。

## 数据归属与升级

首条消息按租户、用户和提交键组合去重。单用户会话归保留身份 `local/local`，多用户模式下不可见。多人会话只对原来的租户和用户组合可见。不要把离职用户的标识重新分配给其他人。

会话列表、历史、提交和回执、SSE、下载、反馈、停止和追踪跳转均按会话归属校验。SDK 使用服务端生成的会话 UUID 定位工作目录，浏览器不能传入目录路径。实例状态和模型能力是共享信息。拥有宿主机、数据库、Agent Server 令牌或 Langfuse 项目权限的管理员仍可能访问多位用户的数据。请分别管理这些权限。

网页启动时读取 `GET /v1/me`，侧栏显示当前用户和租户。待确认提交记录按身份和会话分开保存。更换用户时使用独立浏览器配置文件，避免共享浏览器缓存的 Basic 凭证。

## 共享节点管理授权

默认单人模式和普通账号均不能变更共享节点的接单状态。多用户部署中，仅在受信任运维账号的 `NAVI_USERS` 条目内增加 `"manageRuntimes":true`，再同步重启所有控制面实例。该授权影响整个共享节点池，包括其他租户的派发。它不授予查看他人会话、追踪、文件或管理他人沙箱的权限。更换身份源时，未实现 `canManageRuntimes` 的提供者默认拒绝管理请求。
