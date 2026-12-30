# 阿里云 Agent Sandbox + AgenticFS 快速搭建

[文档导航](README.md)

以杭州和 Agent Sandbox 极速版为例。NaviPlane 按需创建沙箱，将 Git 工作树保存在 AgenticFS 的 `/work/repo`。沙箱释放后，下一台实例可重新挂载该会话的目录。普通文件和 Git 目录共用此挂载，终端支持手动保存离线副本。

## 1. 准备阿里云资源

1. **沙箱**　在杭州创建 Team 和 [API Key](https://help.aliyun.com/zh/agent-sandbox/create-api-key)，选择可用模板。项目已用 `code-interpreter-v1` 验证。无需手动创建沙箱实例。
2. **存储**　在同地域的 NAS 控制台创建 AgenticFS 文件系统、AgenticSpace 和启用 RAM 认证的 Access Point。等待接入点变为 `active`，记下接入点 ARN。准备能访问它的 VPC、交换机和安全组。
3. **权限**　在 RAM 控制台创建角色，例如 `NaviPlaneSandboxStorageRole`，信任主体选择「云服务 → 函数计算 FC」。按[官方挂载策略](https://help.aliyun.com/zh/agent-sandbox/create-an-agenticfs-volume)创建自定义策略，将 `nas:ClientMount`、`nas:ClientWrite` 和 `nas:ClientRootAccess` 授予该角色。用 `nas:AccessPointArn` 将授权限定到目标接入点。详见[角色配置](https://help.aliyun.com/zh/agent-sandbox/create-ram-role)。
4. **存储卷**　在 Agent Sandbox 中选择 API Key 所属的 Team，打开「存储卷 → 创建存储卷」，类型选 AgenticFS。选择上面的角色、网络和接入点，保存后记下[卷名](https://help.aliyun.com/zh/agent-sandbox/mount-agenticfs-volume-1)。已有卷可在「编辑」中更新角色。

## 2. 配置 NaviPlane

在项目根目录创建或更新 `.local/cloud.env`，填入自己的 API Key 和卷名。仅在部署环境保存真实值。采用命名卷时，留空动态挂载的五项配置。

```dotenv
NAVI_DEFAULT_SANDBOX=true
SANDBOX_PROVIDER=e2b
SANDBOX_API_KEY=<沙箱 API Key>
SANDBOX_API_URL=https://api.cn-hangzhou.sandbox.aliyuncs.com
SANDBOX_DOMAIN=cn-hangzhou.sandbox.aliyuncs.com
SANDBOX_TEMPLATE=code-interpreter-v1
SANDBOX_AGENTICFS_VOLUME=navi-plane-agentic-fs
SANDBOX_AGENTICFS_ENDPOINT_IP=
SANDBOX_ALLOW_INTERNET=false
SANDBOX_IDLE_TIMEOUT_SECONDS=1800
SANDBOX_RETENTION_SECONDS=7200
```

默认拒绝公网出站。若网络策略也拦截存储流量，将 `SANDBOX_AGENTICFS_ENDPOINT_IP` 填为已核实的存储端点私网 IPv4。只填单个地址，程序自动追加 `/32`。杭州实测需要此项。检出公开 GitHub 仓库时另加 `SANDBOX_ALLOWED_DOMAINS=github.com`。

## 3. 验证与启动

在已安装依赖的项目根目录运行。若终端已导出 `SANDBOX_*` 变量，请先确认使用的是同一套配置，检查脚本优先采用进程环境。

```sh
chmod 600 .local/cloud.env
pnpm sandbox:check
pnpm sandbox:check --live
```

第一条检查只验证 API 认证。第二条检查会创建两个**计费实例**，用本地 Git 仓库验证持久化，无需访问 GitHub。看到两次释放确认，且重建后分支、提交、未提交修改和 SHA-256 均匹配，才算通过。

已有模型和数据库配置时，运行 `pnpm dev:pool:cloud`，新建会话并选择「云端 Linux」。默认空闲 30 分钟休眠，连续未使用 2 小时释放。释放沙箱后卷内数据仍保留。

修改环境文件后重启对应云端 Agent Server，在新会话中确认目标标有 AgenticFS。旧会话沿用创建时的配置。用 Bash 执行 `mountpoint -q /work && ls -la /work`，在「工作区」查看文件。挂载缺失时停止操作，不要用 mkdir 补建挂载点。

**常见问题**　遇到 `403 mount_denied`，检查卷绑定的角色、FC 信任关系和接入点授权。实例创建成功但目录访问超时，检查 VPC、安全组和存储端点出站规则。详见[挂载说明](sandbox.md#已创建存储卷)和[完整 GitHub 验收](workspace.md#跨实例验收)。
