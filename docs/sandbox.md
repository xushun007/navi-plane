# 云端 Linux 沙箱

[Agent 配置](agents.md) · [会话工作区](workspace.md) · [运行与调度](scheduling.md)

## 接入阿里云 Agent Sandbox 极速版

开通服务后，在目标地域创建 Team 和 [API Key](https://help.aliyun.com/zh/agent-sandbox/create-api-key)。无需手动创建实例。以下为上海示例，API 地址和域名必须与密钥地域一致。

本地使用单独的 `.local/cloud.env`，限制为当前系统用户可读写。请勿把真实值复制到示例、前端或日志。

```dotenv
NAVI_DEFAULT_SANDBOX=true
SANDBOX_PROVIDER=e2b
SANDBOX_API_KEY=
SANDBOX_API_URL=https://api.cn-shanghai.sandbox.aliyuncs.com
SANDBOX_DOMAIN=cn-shanghai.sandbox.aliyuncs.com
SANDBOX_TEMPLATE=code-interpreter-v1
SANDBOX_IDLE_TIMEOUT_SECONDS=1800
SANDBOX_RETENTION_SECONDS=604800
SANDBOX_MAX_CONCURRENT=3
SANDBOX_ALLOW_INTERNET=false
```

1. 运行 `pnpm sandbox:check`。只读取一次沙箱列表，不创建实例。401 时核对完整密钥、启用状态、有效期和所属地域。不要把 API Key ID、脱敏值或 RAM AccessKey 填进来。
2. 运行 `pnpm sandbox:check --live` 会产生费用。仅在确认可用额度后执行。它依次创建两个临时实例，使用合成附件测试非 root 命令、Python、检查点回传和跨实例恢复。每次尝试结束都会请求销毁。没有模型请求。
3. 使用已有的模型配置，运行 `pnpm dev:pool:cloud`。它在双实例池基础上增加 4314 云执行实例。避免和已有开发池同时占用同一端口。新建会话选择带「云端 Linux」标识的模型或 Agent。普通 `pnpm dev:pool` 不加载该文件。
4. 可发送「请在 /work 用 Python 计算 6×7 并写入 result.txt」。打开工作区查看结果。下一轮验证 Agent 能否读到该文件。

单实例与 Compose 可改用根目录 `.env` 或 Agent Server 的进程环境。Compose 共享配置会影响两个 Agent Server。所有 SANDBOX_* 变量应来自同一来源。通过进程传入模型参数时，也要通过进程传入沙箱配置。请勿设置 E2B_SANDBOX_URL。更换 Key 后重启读取该文件的实例。

## 会话资源面板

打开已选「云端 Linux」的会话，点击顶部「云沙箱」。首次调用 Bash 时创建实例，普通对话不会创建或唤醒。面板展示实例 ID、状态、CPU 与内存规格、启动与最近使用时间、累计运行时长和算力费估算。打开时每 10 秒更新，查看面板不会续期。费用按中国内地通用型的 [公开单价](https://help.aliyun.com/zh/agent-sandbox/product-overview/billing-overview) 和观察到的运行时间估算，不含磁盘、流量、折扣与其他费用。休眠期间仍可能产生存储费。

- 可以手动休眠、唤醒、确认销毁。任务执行中禁用资源操作。销毁会停止进程并清除未持久化的文件。下次执行 Bash 时会从已保存的工作区重建。
- 默认空闲 30 分钟休眠，自最近使用或手动唤醒起连续 7 天未使用后销毁。控制面每 30 秒扫描到期会话，跳过运行中的任务及已有操作的会话。不可用时延后处理。配置单位为秒，空闲时间至少 300 秒，保留时间必须大于空闲时间且最多 604800 秒。
- 调用 [E2B 兼容接口](https://help.aliyun.com/zh/agent-sandbox/lifecycle) 前请确认账号支持暂停与恢复。平台同时请求云端在超时后暂停。控制面停机或网络异常时，实际状态和费用应在云控制台核实。
- 实例绑定和计时由 PostgreSQL 保存。仅当前租户和所有者可访问。GET /v1/sessions/:id/sandbox 只读查询，POST 同一路径携带实例 id 和 action（pause、resume、destroy）。手动操作与新任务互斥，旧实例或冲突返回 409。网络结果不明确时先刷新确认，操作保留期最长 90 秒。
- 升级时先排空旧任务，再同步更新控制面和所有 Agent Server。旧会话不会自动找回已销毁的实例，首次调用时可从已有工作区重新开始。

## 生命周期与限制

- 默认 just-bash。目标版本绑定服务地址、域名、模板和网络策略。切换执行环境需新建会话。旧会话需要保留匹配的实例才能继续执行。
- 使用 [E2B TypeScript SDK](https://help.aliyun.com/zh/agent-sandbox/using-the-cloud-sandbox-via-the-sdk) 2.51.0（MIT）。`sandbox/e2b.ts` 处理厂商协议，`sandbox/session.ts` 管理执行连接，`sandbox/transfer.ts` 负责文件转换。每个 Agent Server 默认限制同时执行的沙箱连接为 3 个。该配置不限制所有会话保留的实例总数。
- 模板需具备 python3、/usr/bin/python3、user 用户，并预留 /work 与 /input。工作区同步程序以 root 读取临时载荷并更新只读附件，降权后同步 /work。模型发出的命令由 user 执行。请使用可信模板，禁止预装密钥、挂载宿主目录或授予不必要的云角色。
- 同一会话跨轮连接同一实例。重新连接时以最近确认的工作区为准，包括用户手动保存的内容。保留 /tmp 和项目内 .git、node_modules、.venv、__pycache__ 等临时目录，移除上轮过期的附件。临时数据、进程和可执行权限不保证在实例销毁重建后恢复。
- /work 检查点仍限制 256 项、合计 2 MiB。只保存普通文件内容和目录结构，拒绝链接、设备和特殊文件。大仓库可在 /tmp 临时处理。单次命令输出超过 1 MiB 会中止，返回给模型的每路输出最多 8192 字符加截断提示。
- 取消任务会尝试停止当前命令，保留会话绑定。失败命令的 /work 修改不提交。后台进程、临时目录和外部操作无法通过检查点回滚。系统不自动重放命令，云服务异常不回退到本地执行。
- 默认禁止公网入站并使用 [出网规则](https://help.aliyun.com/zh/agent-sandbox/network-access-control) 禁止 IPv4 出站。开启 SANDBOX_ALLOW_INTERNET 后允许公网出站，仍拒绝常见内网和链路本地网段。开放网络会使工作文件和附件存在外发风险。首版未提供逐命令审批和公共端口代理。
