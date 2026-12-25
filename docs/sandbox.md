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
SANDBOX_IDLE_TIMEOUT_SECONDS=900
SANDBOX_MAX_CONCURRENT=3
SANDBOX_ALLOW_INTERNET=false
```

1. 运行 `pnpm sandbox:check`。只读取一次沙箱列表，不创建实例。401 时核对完整密钥、启用状态、有效期和所属地域。不要把 API Key ID、脱敏值或 RAM AccessKey 填进来。
2. 运行 `pnpm sandbox:check --live` 会产生费用。仅在确认可用额度后执行。它依次创建两个临时实例，使用合成附件测试非 root 命令、Python、检查点回传和跨实例恢复。每次尝试结束都会请求销毁。没有模型请求。
3. 使用已有的模型配置，运行 `pnpm dev:pool:cloud`。它在双实例池基础上增加 4314 云执行实例。避免和已有开发池同时占用同一端口。新建会话选择带「云端 Linux」标识的模型或 Agent。普通 `pnpm dev:pool` 不加载该文件。
4. 可发送「请在 /work 用 Python 计算 6×7 并写入 result.txt」。打开工作区查看结果。下一轮验证 Agent 能否读到该文件。

单实例与 Compose 可改用根目录 `.env` 或 Agent Server 的进程环境。Compose 共享配置会影响两个 Agent Server。所有 SANDBOX_* 变量应来自同一来源。通过进程传入模型参数时，也要通过进程传入沙箱配置。请勿设置 E2B_SANDBOX_URL。更换 Key 后重启读取该文件的实例。

## 生命周期与限制

- 默认 just-bash。只为启用 Bash 且显式配置 e2b 的目标创建云实例。目标版本绑定服务地址、域名、模板和网络策略。切换执行环境需新建会话。旧会话需要保留匹配的实例才能继续执行。
- 使用 [E2B TypeScript SDK](https://help.aliyun.com/zh/agent-sandbox/using-the-cloud-sandbox-via-the-sdk) 2.51.0（MIT）。`sandbox/e2b.ts` 处理厂商协议，`sandbox/session.ts` 管理任务与释放，`sandbox/transfer.ts` 负责虚拟文件转换。未部署单独的编排服务。
- 第一次 Bash 调用才分配实例。每个 Agent Server 默认最多同时分配 3 个。每轮串行执行，共用一个实例。运行命令时定期续期，续期不算模型进展。空闲过期后从最近一次成功检查点重新创建。任务结束、取消和命令失败时尝试释放。网络故障或进程崩溃可能留下短期计费实例，依赖服务端 TTL 回收。遇到释放告警请在控制台核查。
- 模板须具备 python3、user 用户，预留 /work 与 /input 路径供初始化。只在新实例初始化时以 root 建立工作目录和只读文本附件。命令和快照导出指定 user。请使用可信模板，禁止预装密钥、挂载宿主目录或授予不必要的云角色。
- /work 沿用 256 项、2 MiB 合计限制。仅保存目录、普通文件名与文件内容，不保留 Unix 模式。拒绝链接、设备和特殊文件。跳过 .git、node_modules、.venv 和 __pycache__ 目录。大仓库可在 /tmp 临时处理，只把成果放入 /work。命令输出合计超过 1 MiB 会中止，返回给模型的每路输出最多 8192 字符加截断提示。
- 失败时保留上一份已确认的检查点，临时进程和依赖随实例释放。外部操作无法回滚，不自动重放命令。云服务异常不回退到本地执行。
- 默认禁止公网入站并使用 [出网规则](https://help.aliyun.com/zh/agent-sandbox/network-access-control) 禁止 IPv4 出站。开启 SANDBOX_ALLOW_INTERNET 后允许公网出站，仍拒绝常见内网和链路本地网段。开放网络会使工作文件和附件存在外发风险。首版未提供逐命令审批、公共端口代理和跨轮进程续接。
