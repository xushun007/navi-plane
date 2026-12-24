# 本地开发认证

[文档导航](README.md) · [HTTP API](api.md)

默认使用单人模式，所有请求共享 `tenantId=local`、`ownerId=local`。服务只应绑定回环地址。HTTP Basic 不加密凭证，开发配置只适用于本机受信任的测试用户和数据。请勿对公网开放服务、提交 `.env` 或分享包含环境变量的日志和 Compose 展开结果。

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

升级前备份数据库并停止所有旧控制面。迁移 011 将存量会话归给保留身份 `local/local`，并把首条消息的唯一索引改为租户、用户和提交键组合。禁止新旧控制面混跑。多用户模式下存量会话不可见，恢复单人模式可重新访问。多人会话只对原来的租户和用户组合可见。不要把离职用户的标识重新分配给其他人。

会话列表、历史、提交和回执、SSE、下载、反馈、停止和追踪跳转均按会话归属校验。SDK 使用服务端生成的会话 UUID 定位工作目录，浏览器不能传入目录路径。实例状态和模型能力是共享信息。拥有宿主机、数据库、Agent Server 令牌或 Langfuse 项目权限的管理员仍可能访问多位用户的数据。请分别管理这些权限。

网页启动时读取 `GET /v1/me`，侧栏显示当前用户和租户。待确认提交记录按身份和会话分开保存。更换用户时使用独立浏览器配置文件，避免共享浏览器缓存的 Basic 凭证。
