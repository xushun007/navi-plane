# 云端 Linux 沙箱

[文档导航](README.md) · [云端工具环境与就绪检查](environment.md)

[Agent 配置](agents.md) · [会话工作区](workspace.md) · [运行与调度](scheduling.md) · [阿里云沙箱与 AgenticFS 快速搭建](aliyun-sandbox.md)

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
SANDBOX_RETENTION_SECONDS=7200
SANDBOX_MAX_CONCURRENT=3
SANDBOX_ALLOW_INTERNET=false
```

1. 运行 `pnpm sandbox:check`。只读取一次沙箱列表，不创建实例。401 时核对完整密钥、启用状态、有效期和所属地域。不要把 API Key ID、脱敏值或 RAM AccessKey 填进来。
2. 运行 `pnpm sandbox:check --live` 会产生费用。仅在确认可用额度后执行。命名卷模式验证 /work 重挂载、Git 状态、附件和文件读取。快照模式验证检查点回传和跨实例恢复。每次尝试结束都会请求销毁。没有模型请求。
3. 使用已有的模型配置，运行 `pnpm dev:pool:cloud`。它在双实例池基础上增加 4314 云执行实例。避免和已有开发池同时占用同一端口。新建会话点击助手名称，在「高级设置」将运行环境设为「云端 Linux」并应用。普通 `pnpm dev:pool` 不加载该文件。
4. 可发送「请在 /work 用 Python 计算 6×7 并写入 result.txt」。打开工作区查看结果。下一轮验证 Agent 能否读到该文件。

单实例与 Compose 可改用根目录 `.env` 或 Agent Server 的进程环境。Compose 共享配置会影响两个 Agent Server。所有 SANDBOX_* 变量应来自同一来源。通过进程传入模型参数时，也要通过进程传入沙箱配置。请勿设置 E2B_SANDBOX_URL。更换 Key 后重启读取该文件的实例。

## 会话资源面板

打开已选「云端 Linux」的会话，点击顶部「云沙箱」。首次调用 Bash 时创建实例，普通对话不会创建或唤醒。面板展示实例 ID、状态、CPU 与内存规格、启动与最近使用时间、累计运行时长和算力费估算。打开时每 10 秒更新，查看面板不会续期。费用按中国内地通用型的 [公开单价](https://help.aliyun.com/zh/agent-sandbox/product-overview/billing-overview) 和观察到的运行时间估算，不含磁盘、流量、折扣与其他费用。休眠期间仍可能产生存储费。

- 可以手动休眠、唤醒、确认销毁。任务执行中禁用资源操作。销毁会停止进程并清除未持久化的文件。下次执行 Bash 时会从已保存的工作区重建。
- 默认空闲 30 分钟休眠，自最近使用或手动唤醒起连续 2 小时未使用后销毁。前 30 分钟计入这 2 小时。控制面每批最多选择 16 个到期会话，结束 30 秒后再扫描。运行中、已有操作或数据库行被锁的会话会被跳过。跳过不会刷新使用时间，解锁后仍按原到期时间检查。不可用时延后处理。配置单位为秒，空闲时间至少 300 秒，保留时间必须大于空闲时间且最多 604800 秒。
- 调用 [E2B 兼容接口](https://help.aliyun.com/zh/agent-sandbox/lifecycle) 前请确认账号支持暂停与恢复。平台同时请求云端在超时后暂停。控制面停机或网络异常时，实际状态和费用应在云控制台核实。
- 实例绑定和计时由 PostgreSQL 保存。仅当前租户和所有者可访问。GET /v1/sessions/:id/sandbox 只读查询，POST 同一路径携带实例 id 和 action（pause、resume、destroy）。手动操作与新任务互斥，旧实例或冲突返回 409。网络结果不明确时先刷新确认，操作保留期最长 90 秒。
- 升级时先排空旧任务，再同步更新控制面和所有 Agent Server。旧会话不会自动找回已销毁的实例，首次调用时可从已有工作区重新开始。

## 生命周期与限制

- 默认 just-bash。目标版本绑定服务地址、域名、模板和网络策略。切换执行环境需新建会话。旧会话需要保留匹配的实例才能继续执行。
- 使用 [E2B TypeScript SDK](https://help.aliyun.com/zh/agent-sandbox/using-the-cloud-sandbox-via-the-sdk) 2.51.0（MIT）。`sandbox/e2b.ts` 处理厂商协议，`sandbox/session.ts` 管理执行连接，`sandbox/transfer.ts` 负责文件转换。每个 Agent Server 默认限制同时执行的沙箱连接为 3 个。该配置不限制所有会话保留的实例总数。
- 模板需具备 python3、/usr/bin/python3、user 用户，并预留 /work 与 /input。工作区同步程序以 root 读取临时载荷并更新只读附件，仅快照模式降权后同步 /work。模型发出的命令由 user 执行。请使用可信模板，禁止预装密钥、挂载宿主目录或授予不必要的云角色。
- 同一会话尽量复用实例。每轮首次连接云端 Bash 时，用本轮已通过附件解析的原件重建只读 /input，包含图片和 Office 原始字节。无附件时清空旧目录内容。刷新发生在连接时，上一轮的进程和终端可能仍可读取旧数据。不要把同一会话的不同轮次当作安全隔离边界。持久卷模式重连时只刷新 /input，保留 /work 中的 Git 和所有改动。快照模式重新连接时以最近确认的工作区为准，包括用户手动保存的内容。保留 /tmp 和项目内 .git、node_modules、.venv、__pycache__ 等临时目录，移除上轮过期的附件。临时数据、进程和可执行权限不保证在实例销毁重建后恢复。
- 云端 /work 检查点限制 100000 项、合计 500 MiB、单文件 2 MiB。只保存普通文件内容和目录结构，拒绝链接、设备和特殊文件。大仓库可在 /tmp 临时处理。单次命令输出超过 1 MiB 会中止，返回给模型的每路输出最多 8192 字符加截断提示。
- 取消任务会尝试停止当前命令，保留会话绑定。快照模式下失败命令不生成检查点。直挂卷保留已写入的变更。后台进程、临时目录和外部操作无法通过检查点回滚。系统不自动重放命令，云服务异常不回退到本地执行。
- 默认禁止公网入站并使用 [出网规则](https://help.aliyun.com/zh/agent-sandbox/network-access-control) 禁止 IPv4 出站。开启 SANDBOX_ALLOW_INTERNET 后允许公网出站，仍拒绝常见内网和链路本地网段。开放网络会使工作文件和附件存在外发风险。首版未提供逐命令审批和公共端口代理。

## 直接查看云端文件

在「云沙箱」中唤醒已有实例，再点「打开终端」。执行 `pwd; id; ls -la /work` 可核对用户和工作区。终端使用原实例上的独立 PTY，起始目录为 /work。关闭窗口后重新连接会创建新 Shell，平台不会重放命令。网页终端不能连接宿主机，也不会公开沙箱端口。

- 持久卷模式直接写入 /work。按需点击「保存离线副本」，仅供离线只读浏览，不会回写到卷。关闭终端不会自动生成副本。
- 快照模式的「保存工作区」将 /work 发布为会话检查点。正常关闭先检查能否保存，停止 PTY 后再次捕获。临时依赖建议放在 /tmp。检查点失败时请在当前终端中清理并重试。
- 快照模式下，如果已保存文件与实例不一致，连接会被拒绝。先核实两端内容，再决定是否运行 Bash。下一次 Bash 会以已保存的 /work 为准。强制断网、进程崩溃或磁盘故障时，最后一次确认保存之后的更改可能遗失。
- 终端独占会话写权限，执行任务、修改工作区和资源操作需要先关闭终端。终端无输入输出达到空闲时间后关闭，实例另行进入空闲回收。上游异常断开时保留最多 90 秒的操作租约。
- [xterm.js](https://github.com/xtermjs/xterm.js) 和 FitAddon 按需加载，负责终端显示和尺寸适配。[Fastify WebSocket](https://github.com/fastify/fastify-websocket) 转发经过身份、来源和协议校验的消息。[E2B PTY](https://github.com/e2b-dev/E2B/tree/main/packages/js-sdk/src/sandbox/commands) 只在 Agent Server 内部访问。三者均采用 MIT 许可。部署代理须保留 Host、Origin、协议和 WebSocket Upgrade，禁止直接暴露 Agent Server。

## 限定公网出站

在 `.local/packages.env` 设置以下内容，保留 `.local/cloud.env` 中的 `SANDBOX_ALLOW_INTERNET=false`。运行 `pnpm dev:pool:network` 会保留 4314 云节点并增加 4315 限定联网节点。新会话在「高级设置」选择「云端 Linux」，将联网权限设为「限定联网」并应用。线上部署可直接将同一配置传入指定节点。

```dotenv
SANDBOX_ALLOWED_DOMAINS=github.com,codeload.github.com,raw.githubusercontent.com,api.github.com,registry.npmjs.org,pypi.org,files.pythonhosted.org
```

按精确域名配置，最多 64 个。出站策略以拒绝全部 IPv4 为基线。域名获准后，Bash 和终端会使用对应的官方 npm 或 PyPI 源。下载重定向、Git 子模块、依赖脚本仍可能访问其他域名。允许域名同时允许向这些站点发送数据，避免在含敏感文件的环境运行不可信代码。

## AgenticFS 持久目录

[地域和白名单](https://help.aliyun.com/zh/agent-sandbox/persistence-storage/) · [动态挂载要求](https://help.aliyun.com/zh/agent-sandbox/mount-agenticfs-dynamically)

杭州可用，按产品要求申请白名单。准备同地域的 AgenticFS、AgenticSpace、已启用 RAM 认证且处于 active 的接入点，以及可达的 VPC、交换机和安全组。RAM 角色须信任函数计算并仅授予目标接入点所需权限。自定义 MicroVM 模板要预装存储客户端。使用 UID 和 GID 均为 1000 的 user 账号。

### 已创建存储卷

使用与 API Key 同 Team、同地域的 [AgenticFS Volume](https://help.aliyun.com/zh/agent-sandbox/mount-agenticfs-volume-1)。在目标节点的 .local/cloud.env 中设置 SANDBOX_AGENTICFS_VOLUME 为卷名，保留原有沙箱连接参数。不要填写卷 ID。该方式使用卷中保存的 RAM 角色和 VPC 配置，与下方五项动态挂载参数互斥。更换卷会改变目标指纹，需保留旧节点为原会话服务。

- 如果已创建实例但首次访问目录超时，核对出站策略。杭州实测在 .local/cloud.env 中设置 `SANDBOX_AGENTICFS_ENDPOINT_IP` 后恢复正常。填写经核对的存储服务私网 IPv4，不带掩码。系统仅为该地址添加一条 /32 出站例外，保留已有域名列表和默认拒绝策略。该例外按主机生效，未限定端口。不要填写本机回环代理地址、网段或公网地址。若存储端点 IP 变化，需更新配置并重新验证。该参数仅适用于命名卷。
- 模板必须支持 mount、mountpoint 和绑定挂载，预留 /mnt/navi 与 /work。平台先将卷挂在 /mnt/navi/volume，限制父目录仅 root 可访问，再将会话 UUID 子目录绑定到 /work。普通 user 必须看不到父目录且能读写自己的挂载。挂载或隔离检查失败时停止执行，不回退到临时磁盘。仅用于同一信任域，不授予用户 root 权限。
- 命名卷绑定后由 root 核实挂载点和会话源目录指向同一目录，并在实例根目录写入只读的 `/.navi-volume-<会话标识>`。模板须允许 root 写入根目录，禁止普通用户写入。当挂载信息不显示绑定子路径时，用记录中的设备号和 inode 校验当前工作区。旧实例若缺少记录且不显示绑定子路径，先确认工作已持久化并释放旧实例，再用新版本重建。不要手工伪造记录。
- 运行 `pnpm sandbox:check --live` 验证挂载。验收使用两个计费实例，禁用公网，在随机目录中创建本地 Git 仓库和工作树，修改已跟踪文件并添加未跟踪文件。确认第一台实例已释放后再创建第二台，核对分支、提交、状态和 SHA-256。成功后删除测试工作树，可能保留空目录。失败时检查输出的测试 Session 对应目录。该检查独立于 GitHub 可用性。
- 如果列表可读但创建返回 mount_denied，检查卷配置的[角色信任关系](https://help.aliyun.com/zh/agent-sandbox/create-ram-role)、[挂载授权](https://help.aliyun.com/zh/agent-sandbox/create-an-agenticfs-volume)及 Access Point 状态。仅凭 403 无法判定缺失的具体授权。

### 动态挂载

将下面五项一起加入目标 Agent Server 的沙箱配置。Access Point 填根地址，含末尾的 `:/`，不要填普通 NAS 地址。为保留旧会话，请保留原节点并在独立节点上启用新策略。

```dotenv
SANDBOX_AGENTICFS_ACCESS_POINT=ap-xxx.fs-xxx.cn-hangzhou.nas.aliyuncs.com:/
SANDBOX_ROLE_ARN=acs:ram::1234567890123456:role/navi-storage
SANDBOX_VPC_ID=vpc-xxx
SANDBOX_SECURITY_GROUP_ID=sg-xxx
SANDBOX_VSWITCH_ID=vsw-xxx
```

- 服务端使用去掉连字符的会话 UUID 作为远端子目录。创建时动态挂到 /work，检查挂载和读写权限。已有实例不自动挂载。无需创建 Volume。
- 新会话的 /work 直写远端，不自动生成工作区检查点，取消任务无法撤销写入，销毁沙箱也不会清理数据。保留策略和费用由存储服务独立管理。
- 接入点决定授权范围，子目录仅组织数据。单个配置适用于同一信任域。互不信任的用户或租户必须分离接入点、角色和可访问执行池。当前共享池未实现按用户分配接入点。
- 使用配置了上述变量的 `.local/cloud.env` 或完整进程环境执行 `pnpm sandbox:check --live`。验证程序会付费创建两个临时实例，在同一随机会话写入测试文件，销毁后重建并核对文件，再清理测试文件和实例。可能留下空目录。仅运行 `pnpm sandbox:check` 只验证列表访问。

## 云沙箱实时预览

在本机运行 `pnpm dev:pool:network`，选择云端 Linux 会话。可用下面的任务验收。

> 在 /work/demo 创建一个最小 Vite 页面，显示“第一版”。后台启动服务，监听 127.0.0.1 的 5173 端口，用 curl 验证后保留进程。告诉我如何在 NaviPlane 查看。

点击会话顶部的「实时预览」窗口图标，核对端口，确认来源可信后点「启动预览」。保持侧栏打开，在对话里让 Agent 把标题改成“第二版”。正常情况下 Vite 会自动更新。可以切换手机宽度、收起侧栏或刷新连接。关闭后重新打开需要重新确认。沙箱的回环地址仅在云实例内有效。

- Bash 成功后仅探测监听端口，页面脚本需要用户确认。默认按顺序识别 5173、3000、4173、8080、8000、5174、3001、4200、4321、5000、8501、7860。可手动选择 1024–65535，保留 49983。只接受沙箱 user 用户在回环或通配地址上的监听。端口存在不保证服务已就绪或提供 HTTP。
- 控制面 dev 脚本默认启用，设置 `NAVI_PREVIEW=0` 可关闭。直接启动控制面时设置 `NAVI_PREVIEW=1` 开启。需本机使用 localhost 或 127.0.0.1 的 HTTP 页面，预留本机 4321 端口，并允许浏览器解析 *.localhost。远程部署和 HTTPS 入口暂不支持。已有文件预览独立可用。
- 休眠时请先从资源面板唤醒。Agent Server 重启或连接缓存淘汰后，需要先执行一次 Bash 或连接终端。实例释放后需重新启动服务并按需重装依赖。预览探测不会主动唤醒实例。
- 仅代理 HTTP GET、HEAD 和 WebSocket。应用可以执行脚本并通过 WebSocket 与后端交互，勿输入敏感信息。页面外部资源、嵌套框架和服务工作线程受限。只读源码查看与应用自身的交互权限分开管理。
- 预览支持 HTTP 301、302、303、307、308 跳转。相对路径、根路径、当前预览地址，以及应用返回的 `http://localhost` 或所选端口上的 `http://localhost`、`http://127.0.0.1` 地址，都会留在当前隔离域名内。需要跳转到外部登录服务、其他端口或其他会话的应用会看到拦截提示。无效目标返回 502。
- 网关复用 [@fastify/http-proxy](https://github.com/fastify/fastify-http-proxy)，通过私有 Agent WebSocket 和 E2B 命令流连接沙箱内的应用。镜像需要 /usr/bin/python3、/proc/net/tcp。无需打开[公网访问](https://help.aliyun.com/zh/agent-sandbox/network/)或修改 [Vite allowedHosts](https://vite.dev/config/server-options.html#server-allowedhosts)。SDK 缓存命令输出，单连接累计二进制响应约 48 MiB 后断开，可刷新重连。
- 每个临时地址是独立的访问凭据，勿转发。网关只监听本机，地址有效期 30 分钟，最多保留 128 个。每个请求检查会话归属和实例绑定，存量连接每 15 秒检查一次。过期后请刷新预览。关闭面板会卸载页面，已签发的地址在过期或失效前仍然有效。

## 服务管理

打开「云沙箱 → 服务」。运行中的会话可查看用户监听端口、监听进程 PID 和托管状态。点击「预览」会切换到对应端口的实时预览，应用仍需确认后加载。显示监听只说明存在 TCP 监听，页面是否就绪需要另行验证。列表和日志都支持手动刷新。

- 普通 Bash 或终端启动的非托管进程只提供端口查看与预览。平台不会根据 PID 或端口结束这类进程。
- 托管服务由 Agent 创建启动脚本，在服务面板确认后可停止或再次启动。日志来自同一实例和端口的 journald，包含历次启动记录，最多取最近 80 条，并进行截断和常见凭据脱敏。不要把密钥写入脚本、命令或日志。
- 脚本随工作区保存。服务和日志仅属于当前实例，不随快照恢复。服务运行时读取沙箱内的文件，刚恢复工作区时先让 Agent 执行 Bash 同步。Web 启动会核对服务版本。快照模式另核对已保存的脚本。
- 休眠时先唤醒。释放实例后需要重新安装临时依赖并启动服务。Agent Server 重启后如果连接缓存为空，先执行一次 Bash 或连接终端。任务和终端占用会话期间，服务面板不可启停。

可直接发送以下验收任务。

> 在云沙箱 /work/demo 创建一个展示当前时间的 HTML 页面。创建 /work/.navi/services/5187.sh，内容为 exec python3 -u -m http.server 5187 --bind 127.0.0.1 --directory /work/demo。单独调用 Bash 执行 navi-service start 5187，再通过 curl 验证首页，保留服务。

### 实现和适配

云 Bash 的独立命令 `navi-service start PORT` 由平台处理，仅识别整条命令。终端中没有这个可执行文件。脚本路径固定为 `/work/.navi/services/PORT.sh`，在 `/work` 下以前台方式执行，可读取环境变量 PORT。不要使用 nohup、后台运行或重定向日志。端口范围与实时预览一致。列表最多展示 64 项。

杭州模板实测有 systemd 257 和 journald，未配置用户级 D-Bus。适配器直接调用镜像内的 [systemd-run](https://github.com/systemd/systemd/tree/main/src/run) 建立瞬态系统单元，通过固定 sudo 命令管理，业务脚本以 user 用户运行并启用 NoNewPrivileges。进程组、退出清理、信号和日志交给系统管理，无需安装新守护进程。适配器依赖 Linux /proc、Python 3、systemd、journalctl 和模板的非交互 sudo 能力。其他镜像需要单独验证。

`POST /v1/sessions/:id/sandbox/services` 接受实例 ID 和 list、logs、start、stop 操作。浏览器不能指定执行命令、脚本路径或 PID。每次启动使用独立单元名，启停校验服务版本，并复用会话排他租约。结果不明时保留租约直至过期，不重试写操作。启动成功表示已运行启动脚本，进程仍可能因应用错误退出，需查监听状态和日志。

`pnpm sandbox:check --services` 会付费创建一个临时沙箱，无需模型调用。它检查 HTTP 就绪、日志、停止、重启及旧版本请求被拒绝，结束后请求释放实例。2026-12-25 已通过杭州实测，另用真实 DeepSeek 和 Chrome 验证了从会话启动、查看日志、停止、重新启动及打开预览。

### Agent Server 的出站代理

在需要 HTTPS 代理的主机上，为 Agent Server 和检查脚本设置进程变量 `HTTPS_PROXY`，按需用 `NO_PROXY` 排除 API 主机。小写变量优先。SDK 使用专用网络连接，平台通过 proxy-from-env 按沙箱 API 地址选择一条路由，传给 E2B 的 API 和命令通道。代理需允许连接 API 及实例域名。代理不会注入沙箱，也不改变工作区的出网权限。Compose 部署时须在执行容器内配置可达的代理。请勿将带凭据的代理地址写入仓库。

## 已绑定实例的访问边界

Agent Server 在 [boundAccess](../apps/agent-server/src/index.ts) 校验执行目标和沙箱归属范围，再装配 [SandboxAccess](../apps/agent-server/src/sandbox/access.ts)。供应商仍须核验会话与实例的绑定。预览、服务查询与卷操作只查询已有连接，暂停、释放或连接丢失时不会自动唤醒实例。卷导入在版本检查后重新查询连接，写入结果不确定时不重放。

只有服务启停使用 connectService 重新连接并校验挂载。替换这组连接操作时，用[访问契约测试](../tests/unit/sandbox-access.test.ts)和[预览测试](../tests/unit/preview-agent.test.ts)验证。实例生命周期、交互终端和 AgenticFS 挂载仍有专用实现。
