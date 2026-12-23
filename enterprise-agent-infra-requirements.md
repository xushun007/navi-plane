# Enterprise Agent Infra — 建设需求与参考资料

| 属性 | 内容 |
|---|---|
| 版本 | V0.2 |
| 日期 | 2026-12-23 |
| 用途 | 供 Codex 自主开发、制定实施计划和进行架构评审 |
| 参考架构 | 货拉拉 HClaw 1→10 生产级 Agent 平台 |
| 建设方式 | 独立开源式原型；复用成熟组件，自主掌控 Agent Control Plane、Agent Server 与交互协议 |

## 1. 背景与目标

从 0 到 1 自主开发一套与具体企业无关、可独立部署和验证的通用 Agent 执行基础设施。平台以**可靠执行**为核心，并提供类似主流 AI 聊天产品的一般交互能力（不复制具体产品界面），而非以可视化编排或多 Agent 协作作为默认目标。

第一阶段重点解决多容器环境中 Session 与 Run 的生命周期：创建、执行、路由、恢复、回收，以及状态与计算资源分离。

### 1.1 设计原则

- 复用成熟 Agent Harness，第一阶段集成 Claude Agent SDK，不重复实现 Agent Loop。
- Agent Control Plane 自主掌控；运行时、模型、工具、存储可演进。
- 区分 Session、Run 和 Runtime；Session 不永久绑定单个容器。
- 确定性程序负责调度、状态、权限和验证，模型负责需要智能推理的部分。
- 不强制所有业务 Agent 使用同一 SDK；先有一个可靠实现，再扩展异构 Harness。
- V1 不依赖任何企业内部系统；采用全栈 TypeScript、PostgreSQL、Docker Compose，复用 assistant-ui 与 Claude Agent SDK。企业 SSO、MCP 平台、网关与外部 MQ 均为后续可选集成。
- 按真实业务需求扩展，不提前引入复杂的多 Agent、工作流和 Sandbox 平台。

### 1.2 目标场景

| 场景 | 触发方式 | 示例 |
|---|---|---|
| 交互式 Agent | Web / API / IM | 连续会话、暂停与继续 |
| 事件型 Agent | Webhook / MQ | GitLab MR 触发 CodeReview、CI/CD 触发测试 |
| 定时型 Agent | Cron | 定时巡检、报告生成 |
| 复杂业务 Agent | API / Workflow | 代码分析、历史样本过滤、真实环境验证 |

V1 验收以 Web/API 交互式任务为主，并验证通用 HTTP 事件触发；定时任务、IM、特定 CI/CD 平台接入按需扩展。

## 2. 目标架构

目标架构分为 Agent Execution Infra、Model & Resource Governance、Agent Observability & Evaluation 三大方向。以下是逻辑架构，不代表每个模块必须部署为独立服务。

```mermaid
flowchart TB
    WEB[Web UI: React / assistant-ui] --> IA[REST / SSE Interaction Adapter]
    IA --> GW[Channel Gateway]
    U[Open API / Future IM / CI-CD Event] --> GW
    GW --> TS[Task Scheduler]
    TS --> CP[Agent Control Plane]
    CP --> AS1[Agent Server A]
    CP --> AS2[Agent Server B]
    AS1 --> H1[Claude Agent SDK]
    AS2 --> H2[Claude Agent SDK / Future Harness]
    CP --> SM[Runtime / Sandbox Manager]
    SM -. provision .-> AS1
    SM -. provision .-> AS2
    CP --> DB[(PostgreSQL: Agent / Session / Run)]
    TS --> DB
    TS -. future .-> MQ[(Optional MQ)]
    AS1 --> WS[(Workspace / Session Store)]
    AS2 --> WS
    H1 --> CAP[Skill / MCP / CLI]
    H2 --> CAP
    H1 --> MG[Model Gateway]
    H2 --> MG
    SEC[Identity / Authorization / Credential Proxy] -. enforce .-> GW
    SEC -. enforce .-> AS1
    SEC -. enforce .-> CAP
    CP -. telemetry .-> OBS[OpenTelemetry / Langfuse / Evaluation]
    AS1 -. telemetry .-> OBS
    AS2 -. telemetry .-> OBS
```

## 3. 模块划分及建设方式

| ID | 模块 | 职责 | 建设方式 | 开源或现成候选 |
|---|---|---|---|---|
| M00 | Web Interaction | 会话列表、聊天、流式消息、工具展示、Run 状态、产物查看 | 复用开源组件 + 自建适配 | React、assistant-ui、shadcn/ui、Vite；AG-UI 后续评估 |
| M01 | Channel Gateway | Web/API/IM/Webhook 接入、身份透传、事件转换、流式连接 | V1 内聚于 Control Plane；后续复用网关 | Fastify、APISIX、Envoy；OpenClaw 仅参考交互方式 |
| M02 | Task Scheduler | 触发规则、任务投递、定时、重试、限流 | V1 PostgreSQL 轻量调度 | PostgreSQL；后续 MQ / Temporal |
| M03 | Agent Control Plane | Agent 定义、Session/Run 状态、调度、租约、路由、生命周期 | 核心自建 | TypeScript、Fastify、PostgreSQL；参考 Multica、Paperclip |
| M04 | Agent Server | Harness 适配、远程执行、事件流、取消、会话操作 | 核心自建薄适配层 | 参考 OpenHands Agent Server、Codex App Server |
| M05 | Agent Harness | Agent Loop、上下文管理、工具、Hooks、Skill | SDK 集成 | Claude Agent SDK（首选）、Codex SDK、OpenHands SDK |
| M06 | Runtime / Sandbox Manager | 计算环境分配、隔离、预热、释放、健康管理 | 复用组件/供应商 + Provider 适配 | Docker/K8s、OpenSandbox、K8s Agent Sandbox、OpenKruise Agents；阿里云 FC Sandbox 为托管候选 |
| M07 | Session & Workspace Manager | 会话持久化、映射、文件隔离、恢复、清理 | 自建管理逻辑，复用存储 | PostgreSQL、PVC/NAS、OSS/S3 |
| M08 | Capability / Tool Integration | Skill 注册、版本、分发；MCP/CLI 工具调用 | 复用标准、本地示例工具；后续扩展企业集成 | Agent Skills、ClawHub、agentgateway |
| M09 | Model Gateway | 模型接入、路由、限额、成本、认证 | V1 SDK 直连已配置的模型 API；后续复用网关 | LiteLLM、APISIX AI Gateway、agentgateway |
| M10 | Identity & Security | 用户/Agent 身份、委托授权、凭证、出站访问、安全审计 | 复用基础组件，自建业务授权 | 本地开发认证；后续 OIDC/IAM、OPA、SPIFFE/SPIRE、OpenBao、Envoy |
| M11 | Observability | Trace、日志、指标、Token 与成本 | 开源复用 | OpenTelemetry、Langfuse |
| M12 | Evaluation | 数据集、结果验证、回归、质量门禁 | 复用评测框架，自建业务评判逻辑 | Langfuse、Promptfoo、Inspect AI |

> 开源候选不等于已选定。Claude Agent SDK 是现成 SDK，完整底层运行时并非完全开源；托管 Sandbox 也不属于开源组件。所有候选均需按企业部署、许可证、维护活跃度、数据安全、API 兼容性进行 PoC 后再决定。避免直接 Fork 大型平台作为基础底座。

## 4. V1 范围与已采纳技术组合

V1 为完全独立的参考实现。两个核心后端服务加一个 Web 应用，所有核心功能均可在本地 Docker Compose 中运行，不依赖企业环境。

| 模块 | 已采纳技术方案 | 职责 |
|---|---|---|
| Web Application | React + TypeScript + Vite + assistant-ui + shadcn/ui | 会话交互、实时 Agent 执行展示、历史、停止与恢复 |
| Agent Control Plane | Node.js + TypeScript（strict）+ Fastify | 业务 API、Session/Run/Registry、调度、租约、生命周期、SSE |
| Agent Server | Node.js + TypeScript（strict）+ Fastify + Claude Agent SDK | Harness Adapter、执行、会话恢复、Workspace |
| 数据与调度 | PostgreSQL + Drizzle ORM | 权威状态、持久化事件、轻量任务队列 |
| 接口校验 | Zod | 共享请求、响应、事件契约及运行时校验 |
| 工作区 | Docker named volume / 本地持久目录 | 按 Session 隔离、容器重启后恢复（仅本机 PoC） |
| 观测 | 结构化日志 + OpenTelemetry（按需） | 关联 ID、状态、执行指标 |
| 工程管理与测试 | pnpm Workspace + Vitest + Playwright（Web E2E） | Monorepo、单元/集成/端到端测试 |
| 部署 | Docker Compose | Web、Control Plane、至少两个 Agent Server、PostgreSQL |

```mermaid
flowchart LR
    W[React / assistant-ui] -->|REST / SSE| P[TS Control Plane]
    C[Generic API / Webhook] --> P
    P --> D[(PostgreSQL: State / Queue / Events)]
    P --> S1[Agent Server A]
    P --> S2[Agent Server B]
    S1 --> H[Claude Agent SDK]
    S2 --> H2[Claude Agent SDK]
    H --> M[Configured Model API / Test Tools]
    H2 --> M
    S1 --> V[(Session Workspace Volume)]
    S2 --> V
```

### 4.1 Monorepo 建议结构

```text
agent-infra/
├── apps/
│   ├── web/
│   ├── control-plane/
│   └── agent-server/
├── packages/
│   ├── protocol/
│   ├── database/
│   ├── agent-adapter/
│   └── runtime-provider/
├── tests/
│   └── e2e/
├── docs/
├── docker-compose.yml
└── pnpm-workspace.yaml
```

包按真实依赖逐步创建，不提前为每个逻辑模块建立独立 package。Web 与 Control Plane 共享协议类型，但不直接依赖数据库代码或实时运行时进程。

### 4.2 Web 交互层（V1）

**原则：复用聊天 UI 组件，自建应用结构、Session/Run 数据适配与后端执行协议。** 不 Fork Open WebUI、LibreChat 等全栈产品，不引入其后端、会话数据库与鉴权体系。页面设计应有自己的视觉风格。

| 功能 | 建设方式 | 优先级 |
|---|---|---|
| 会话侧栏、新建和切换会话 | 自建应用壳 + assistant-ui 组件适配服务端 Session 列表 | P0 |
| 消息输入、Markdown、代码块、流式文本和滚动 | assistant-ui 及其渲染组件 | P0 |
| 多轮历史消息 | 服务端持久化，前端按 Session 加载 | P0 |
| Run 状态、执行进度和工具调用展示 | 自定义事件映射与展示组件；工具输入输出摘要脱敏 | P0 |
| 停止执行、异常提示、恢复后继续对话 | 自建；服务端真实状态为准 | P0 |
| 断线重连及历史事件补齐 | REST + SSE 适配，依赖事件序号 | P0 |
| Agent 选择 | 最小配置选择；首版只需支持一个默认 Agent | P0 |
| 文件产物列表/下载 | 自建只读展示，受服务端访问控制 | P1 |
| 重新生成、编辑消息、分支 | P1；先决定 Run/Session 分支语义，不能仅依赖 UI 本地状态 | P1 |
| 工具审批、Generative UI、IM | 按真实场景扩展 | P2 |

前端可以使用 assistant-ui 的自定义 Runtime Adapter；优先评估 ExternalStoreRuntime，以服务端 Session/Run 与事件存储为唯一权威来源。也可先 PoC LocalRuntime，但不得产生第二套独立的持久会话或把 UI 本地 threadId 当作平台 sessionId。通过适配层映射 assistant-ui 消息，而不是把内部 AgentEvent 与具体 UI 框架强耦合。

明确区分停止订阅和取消 Run：页面关闭、刷新或 SSE 断开不自动中止后端任务；只有显式停止按钮才调用取消接口。断线后由历史与事件重放重建视图。V1 以 REST + SSE 为准，未来可通过 Adapter 兼容 AG-UI，无须重写 Control Plane。

### 4.3 暂不建设

V1 不引入 Redis、外部 MQ、Kubernetes、独立模型网关、独立 Sandbox Orchestrator、自研 Harness、通用低代码工作流、跨 Runtime 多 Agent 协作、企业 SSO/MCP 平台、跨地域资源调度、完整 Skill 商店、多模型灰度平台。

Docker Compose 首期验证固定的至少两个 Agent Server 容器；回收先验证释放 Session 对应的 Harness 进程/资源、租约与路由，物理容器动态创建和销毁留给后续 Runtime Provider。默认只运行受信任、无敏感数据的本地测试任务，开发服务绑定本地地址；不等于生产级多租户安全。

## 5. 核心领域模型

| 对象 | 职责及关键属性 |
|---|---|
| AgentDefinition | agentId、version、harnessType、modelRef、skillRefs、toolPolicy、runtimeProfile |
| Session | sessionId、agentId、ownerId、tenantId、harnessSessionId、workspaceRef、status、version |
| Run | runId、sessionId、triggerType、idempotencyKey、agentVersion、status、attempt、deadline |
| Runtime | runtimeId、endpoint、providerRef、status、capacity、heartbeatAt |
| ExecutionLease | sessionId、runId、runtimeId、fencingToken、expiresAt |
| RunEvent | runId、sequence、type、timestamp、payloadRef（必要时脱敏） |
| Artifact | artifactId、sessionId、runId、storageRef、checksum、accessPolicy |

关系：一个 AgentDefinition 可创建多个 Session；一个 Session 可经历多个 Run；一次 Run 由某个 Runtime 承载，每次重试可能绑定新的 Runtime。平台 sessionId 独立于 SDK 内部 session ID。禁止将 Runtime 生命周期当成 Session 生命周期。

### 5.1 状态机建议

```mermaid
stateDiagram-v2
    [*] --> CREATED
    CREATED --> READY
    READY --> ACTIVE
    ACTIVE --> READY: Run terminal
    ACTIVE --> RECOVERING: Runtime lost
    RECOVERING --> READY: Restore or terminate interrupted Run
    RECOVERING --> FAILED
    READY --> CLOSED
    FAILED --> RECOVERING
    FAILED --> CLOSED
    CLOSED --> [*]
```

Run 状态：
```text
QUEUED -> DISPATCHING -> RUNNING -> SUCCEEDED
                             |---> FAILED
                             |---> CANCELLED
                             |---> TIMED_OUT
                             |---> INTERRUPTED
INTERRUPTED -> recovery decision -> new attempt or terminal failure
```

状态及迁移以服务端持久化记录为准；取消尚未执行任务、失败重试、终态幂等、过期租约均需定义。运行中恢复失败不能错误标记为成功。

## 6. 功能需求（V1）

| ID | 优先级 | 功能 | 验收要求 |
|---|---|---|---|
| FR-01 | P0 | Agent Registry | 创建 Agent 定义、配置版本；Run 绑定确定的 Agent 版本 |
| FR-02 | P0 | Session 创建 | 生成平台 ID、配置所有者及 Workspace；记录 Harness 映射 |
| FR-03 | P0 | Run 提交 | 支持会话消息与事件触发；同一幂等键不会创建重复 Run |
| FR-04 | P0 | 多实例调度 | 至少两个 Agent Server 注册并可接收任务；健康异常的实例不再接收新任务 |
| FR-05 | P0 | Session 独占执行 | 同一 Session 的写操作使用权威租约与 fencing token；并发 Run 按明确策略拒绝或排队，不允许同时写 |
| FR-06 | P0 | Agent 执行 | Claude Agent SDK 完成工具调用、消息流式输出和最终状态上报 |
| FR-07 | P0 | 事件流 | 按 Run 订阅消息，支持断线后从最后事件序号恢复；重要事件持久化 |
| FR-08 | P0 | Session 恢复 | Runtime A 退出后，使用持久化会话和 Workspace 在 Runtime B 继续后续交互 |
| FR-09 | P0 | 异常处理 | 处理 Agent Server 失联、租约过期、超时、取消；可证明无副作用的任务才自动重试 |
| FR-10 | P0 | 自动回收 | 按空闲 TTL 释放绑定的 Harness 进程/资源、租约和路由，保留 Session 与文件；固定容器池可继续运行；关闭 Session 按保留策略清理 |
| FR-11 | P0 | 权限和隔离 | 校验访问主体和所属租户；Workspace 按用户/Session 隔离；服务间认证；凭据不写入事件或文件 |
| FR-12 | P0 | 可观测 | 通过 sessionId / runId / runtimeId 串联日志、执行状态、Trace；记录执行和模型用量 |
| FR-13 | P1 | 定时触发 | Cron 与 Runtime 解耦，按触发时刻及任务 ID 去重 |
| FR-14 | P1 | Skill 版本管理 | 支持从 Git/Registry 加载固定版本，记录 Run 的 Skill 版本 |
| FR-15 | P1 | Sandbox Provider | 接入至少一种独立 Sandbox 供应方；支持 create/get/connect/terminate |
| FR-16 | P1 | 质量评测 | 记录预期与实际结果，回归评测可重复执行，按 Agent 版本比较 |
| FR-17 | P0 | Web Chat | assistant-ui 接入 Control Plane；通过 Web 实际创建、切换、继续 Session，展示流式消息和执行状态 |
| FR-18 | P0 | Web 恢复与控制 | 刷新/重连后恢复历史与 Run 进度，显式停止执行，工具调用状态可见；Web 不维护独立会话真相 |

## 7. 接口设计建议

### 7.1 Control Plane 对外 API

以下是契约草案，Codex 可在详细设计阶段形成 OpenAPI 定义。

| Method & Path | 用途 |
|---|---|
| POST /v1/agents | 注册 Agent 定义 |
| POST /v1/sessions | 创建 Session |
| GET /v1/sessions | 分页读取可访问 Session 列表 |
| GET /v1/sessions/{sessionId} | 查询 Session |
| GET /v1/sessions/{sessionId}/messages | 读取持久化消息及当前 Run 摘要 |
| POST /v1/sessions/{sessionId}/runs | 提交 Run，支持 Idempotency-Key |
| GET /v1/runs/{runId} | 查询 Run 状态及结果摘要 |
| GET /v1/runs/{runId}/events | SSE，支持 Last-Event-ID |
| POST /v1/runs/{runId}/cancel | 取消 Run |
| POST /v1/sessions/{sessionId}/resume | 显式恢复 Session |
| DELETE /v1/sessions/{sessionId} | 关闭 Session（按保留策略清理） |

### 7.2 Web SSE 事件协议

事件包含 runId、sessionId、sequence、type、timestamp 和经 Zod 校验的 payload。SSE id 对应可重放的序号，支持 Last-Event-ID，并定义重放与实时订阅的衔接，防止丢事件。V1 至少支持 run.started、message.delta、message.completed、tool.started、tool.completed、run.completed、run.failed、run.cancelled；终态与持久化 Run 状态一致。前端去重合并事件，禁止从工具内部推理数据或原始凭证生成可见 UI。必要时明确事件保留窗口与全量历史重载机制。

### 7.3 Control Plane 与 Agent Server

```typescript
interface AgentRuntimeAdapter {
  createSession(req: CreateSessionRequest): Promise<HarnessSession>;
  resumeSession(req: ResumeSessionRequest): Promise<HarnessSession>;
  run(req: RunRequest): AsyncIterable<AgentEvent>;
  cancel(req: CancelRunRequest): Promise<void>;
  closeSession(req: CloseSessionRequest): Promise<void>;
  health(): Promise<RuntimeHealth>;
}
```

契约需明确 sessionId、runId、attempt、fencingToken、事件序号、Deadline 和幂等规则；管理接口与用户接口分离。V1 仅实现 Claude Adapter，接口避免提前抽象所有 SDK 特性。SDK 原生支持的会话历史、工具审批和续接语义应保留。

### 7.4 执行环境接口（后续扩展）

```typescript
interface RuntimeProvider {
  allocate(spec: RuntimeSpec): Promise<RuntimeHandle>;
  get(runtimeId: string): Promise<RuntimeHandle>;
  terminate(runtimeId: string): Promise<void>;
}
```

第一版采用 Docker Compose 的固定多实例注册；平台支持逻辑 Runtime 资源释放，不要求实现动态 Sandbox Provider。将实际容器生命周期、Harness 资源回收与 Session 解绑分开。

## 8. 可靠性与安全设计要求

### 8.1 一致性和生命周期

- PostgreSQL 作为 Session、Run 和租约的权威存储。Redis 如引入，仅作为缓存/加速，不能形成双权威。
- V1 直接将 Run 作为 PostgreSQL 持久化任务队列，提交 Run 与 QUEUED 状态在同一事务中写入；调度器以事务条件更新或行锁（如 FOR UPDATE SKIP LOCKED）领取，超时租约可重新协调。对 Run 状态、事件持久化和领取过程定义事务边界；引入外部 MQ 后再评估 Transactional Outbox。
- 采用 at-least-once 投递假设；用唯一约束、版本号/CAS、租约及 fencing token 防止重复提交和过期写入。
- 同一 Session 默认串行执行。工作区写入也必须受隔离与有效租约约束；仅在数据库中拒绝旧状态写入不足以保护共享文件，应验证挂载/写权限、终止旧 Runtime 或采用安全的快照/提交机制。
- Runtime 回收时先停止接新任务，等待/取消在途任务，再确认必要会话状态和文件已持久化。
- Session 恢复与 Run 断点续跑必须分开验收。V1 保证容器退出后恢复已持久化会话并继续后续 Run；不承诺从任意 Agent Step 精确恢复。
- 非幂等外部工具（发消息、变更业务数据等）执行结果不明时，应进入 INTERRUPTED/待人工确认，不默认重试。不能宣称 exactly-once 执行语义。
- 灰度升级后续实现；V1 通过排空实例验证正常部署不会主动杀死已接收任务。

### 8.2 持久化与文件

| 数据 | 推荐位置 |
|---|---|
| Agent、Session、Run、执行租约、Outbox | PostgreSQL |
| SDK 会话历史及 Workspace | 按 Session 隔离的持久卷/NAS；按 SDK 支持方式持久化 |
| 执行产物 | 持久化文件目录，后续归档至 OSS |
| 事件 | PostgreSQL 或明确可靠的事件存储 |
| Trace / Token | OpenTelemetry / Langfuse |

容器重启、Pod 迁移和文件恢复需要端到端验证；不得依赖容器临时文件。持久化兼容性以所选 SDK 和实际存储语义测试为准（不要假设所有 SDK 支持从任意外部存储直接恢复）。

### 8.3 安全要求

- 用户身份与 Agent 身份、委托权限、Run scope 分开；每次工具调用依据实际授权。
- 本地开发采用最小化测试认证与服务间 token，不依赖企业认证系统。Web 不直接访问 Agent Server 管理端口；生产接入必须启用可信用户与服务身份认证。
- Agent 进程非 root，限制资源，禁止暴露宿主机 Docker socket、集群管理凭据及共享敏感目录。
- 使用受控模型网关及 MCP，默认拒绝未批准的敏感工具和网络访问；生产前验证网络规则不可由 Agent 绕过。
- 凭证由既有 Secret Manager 或专用代理提供；优先使用短时、最小权限凭证；禁止真实凭证出现在 Prompt、日志、代码库或可读产物中。
- 生产级凭证代理、Egress Policy、身份委托、审计，是开放不可信任务前的必要门槛，而不是未来可随意推迟的优化项。

## 9. 验收测试与开发顺序

### 9.1 P0 端到端验收

| ID | 场景 | 预期 |
|---|---|---|
| T01 | 创建 Agent、Session，提交 Run | 状态成功结束；可订阅事件及查询结果 |
| T02 | 单 Session 连续两轮 | 第二次具有第一轮成功持久化上下文 |
| T03 | 两个 Session 同时执行 | 可在不同 Runtime 执行；状态、文件不串用 |
| T04 | 同一幂等键重复投递 | 仅形成一个逻辑 Run |
| T05 | 同一 Session 并发提交 | 明确串行或拒绝；不存在同时写入 |
| T06 | 杀死已完成第一轮的 Runtime A | Runtime B 恢复 Session、Workspace，并继续第二轮 |
| T07 | Run 中强杀 Runtime | 在约定超时内进入 INTERRUPTED/恢复流程；不重复执行不可确认副作用 |
| T08 | 租约过期、旧 Runtime 回传结果 | 旧 fencing token 无法提交状态或污染已恢复 Workspace |
| T09 | Control Plane 重启、任务队列重复领取 | 已提交且未完成的任务可协调处理；同一有效租约不被并行领取 |
| T10 | SSE 客户端断线并重连 | 从已确认序号恢复；不漏已持久化事件 |
| T11 | 空闲 Session 资源回收 | 释放 Harness 执行资源及绑定；Session 与文件仍可恢复 |
| T12 | 两个用户跨 Session 读写 | 越权请求被拒绝；路径逃逸与跨用户产物访问失败 |
| T13 | 日志与 Trace 检查 | runId 可贯穿调度与执行；无敏感凭证 |
| T14 | 实例排空与重启 | 停止向排空实例分配新 Run，允许正常任务完成或按明确策略中断 |
| T15 | 浏览器新建/切换会话并连续发送两轮消息 | 显示实际流式响应、持久化历史、工具状态及终态；切换会话不串数据 |
| T16 | Run 中刷新 / 关闭浏览器，再重连 | 后端继续执行，恢复历史和已持久事件，无重复消息；停止按钮能显式取消 Run |

建议先以可控 Fake Harness 执行单测和故障注入，再用真实 Claude Agent SDK 完成至少一个端到端恢复测试。不能只用 Mock 就宣称 SDK 的持久化和恢复已经实现。

### 9.2 研发里程碑

| 里程碑 | 交付物 |
|---|---|
| M0 | 现有仓库与规范调查；ADR、接口契约、数据模型、测试计划 |
| M1 | TypeScript Monorepo、两个核心服务骨架、Web 壳；Docker Compose；Fake Harness API 端到端 |
| M2 | Claude Agent SDK 接入；Session / Run / Event 最小闭环；assistant-ui 接入并完成实际 Web 对话 |
| M3 | 多实例注册、PostgreSQL 任务队列、调度、租约、幂等及恢复；Web SSE 断线重连与取消 |
| M4 | Workspace 与持久化；故障注入、取消、TTL 回收、安全边界和观测 |
| M5 | 真实场景 PoC（如 CodeReview 或巡检）；文档、部署指引、回归测试 |
| M6（P1） | SkillHub、独立 Sandbox、Cron、灰度和业务评测按需求逐项推进 |

建议指标：任务成功率、恢复成功率、排队时延、Runtime 启动时延、资源利用率、重复执行率、每 Run token/成本。先实现采集与故障测试，再基于真实负载确定 SLO，不将未经验证的数字当作强制生产指标。

## 10. Codex 开发指令

1. 先检查目标仓库 README、AGENTS.md、当前架构、已有模块、技术栈和测试。若要在 navi-agent 或其他现有仓库实现，保留已实现能力，避免新建一套平行系统。
2. 将本文件视为需求与参考架构。对建议技术栈和接口作必要 ADR；遇到明显冲突说明原因，不擅自改变 V1 目标。
3. 根据里程碑拆分 issue，优先完成 P0，避免提前实现 P1/P2。
4. 每一个独立小功能一次 Git commit；issue 与 PR 使用英文；提交信息清晰表达功能及目的。
5. 每个功能补充单元测试或集成测试；相关改动伴随文档。运行实际构建、测试、静态检查后再提交。不得声称未执行的测试已通过。
6. 重要选型先做最小 PoC，尤其 SDK 会话恢复与外部持久化、共享 Workspace fencing、PostgreSQL 领取与幂等、assistant-ui 自定义 Runtime 与 SSE 衔接、凭证与网络隔离。
7. 不提交真实密钥，提供 .env.example 与最小权限配置。测试默认使用 Fake Harness 或无敏感数据环境，真实模型联调由开发者提供授权凭证。
8. 最终至少交付：README（Docker Compose 本地启动及 Web 访问）、架构图、OpenAPI、共享协议、数据库 migration、自动化测试、故障恢复验证记录、已知限制、后续 issue。
9. 当前任务是自主开发，但不要默认发布到生产或修改外部基础设施；生产上线、外部系统副作用、实际权限和付费资源另行确认。

## 11. 参考资料

### 11.1 核心参考架构（优先）

- 钟晓锋，货拉拉《HClaw 从 0 到 10：货拉拉企业级 Agent 平台架构演进与生产实践》：[InfoQ PPT](https://ppt.infoq.cn/slide/show?cid=174&pid=5495)（可能需要登录；使用已提供的 PDF）。
  - 第 13 页：Claude Agent SDK 选型和 Harness 自建边界。
  - 第 14–16 页：沙箱、凭证、网络安全。
  - 第 17–21 页：Multi-Agent、CLI、SkillHub、Trace。
  - 第 22 页：0→1 总览。
  - 第 24–29 页：状态剥离、分布式 Channel、Sandbox 选型、Workspace 与 1→10 总览。
  - 第 31–36 页：落地规模、安全与测试案例。
  - 第 39 页：技术决策汇总。
- 阅读重点：借鉴其无状态化、调度与计算分离、企业工具及凭证治理。材料未充分披露 Run 断点语义、执行租约、幂等和完整评测体系，因此本需求中的相应设计属于工程推导，并非 HClaw 已实现能力。

### 11.2 开源与 SDK 候选

| 项目 | 参考资料 | 研究重点 |
|---|---|---|
| assistant-ui | [GitHub](https://github.com/assistant-ui/assistant-ui) | React 聊天组件、自定义 Runtime、外部状态、工具显示；V1 优先复用 |
| Vercel AI SDK | [GitHub](https://github.com/vercel/ai) | 自定义 Transport 与 Stream Protocol；替代/参考 |
| Vercel Chatbot | [GitHub](https://github.com/vercel/chatbot) | 完整聊天产品模板；不直接引入后端 |
| AG-UI | [GitHub](https://github.com/ag-ui-protocol/ag-ui) | Agent 与 Web 事件协议；后续兼容 |
| CopilotKit | [GitHub](https://github.com/CopilotKit/CopilotKit) | Agent 交互、Generative UI、人工审批 |
| Open WebUI | [GitHub](https://github.com/open-webui/open-webui) | 完整 AI 对话产品参考 |
| LibreChat | [GitHub](https://github.com/LibreChat-AI/LibreChat) | 多模型、多用户聊天产品参考 |
| shadcn/ui | [GitHub](https://github.com/shadcn-ui/ui) | 基础组件与自主 UI 设计 |
| Claude Agent SDK | [官方文档](https://code.claude.com/docs/en/agent-sdk/overview) | Agent Loop、Session、持久化、Hooks、权限；SDK 商业使用条款 |
| Codex | [GitHub](https://github.com/openai/codex) | SDK/App Server 协议、事件、跨 Harness 扩展 |
| OpenHands | [Software Agent SDK](https://github.com/OpenHands/software-agent-sdk) | Agent Server、HTTP/WS API、Workspace、远程会话 |
| OpenSandbox | [GitHub](https://github.com/opensandbox-group/OpenSandbox) | 统一 Sandbox API、Docker/K8s、预热、网络、生命周期 |
| K8s Agent Sandbox | [GitHub](https://github.com/kubernetes-sigs/agent-sandbox) | Sandbox CRD、Controller、底层 RuntimeClass |
| OpenKruise Agents | [GitHub](https://github.com/openkruise/agents) | Kubernetes Sandbox 生命周期、预热、存储兼容性 |
| Temporal | [GitHub](https://github.com/temporalio/temporal) | Durability、重试、Heartbeat、工作流状态；不等于 Harness 断点恢复 |
| Multica | [GitHub](https://github.com/multica-ai/multica) | 异构 Agent 调度与远程交互参考 |
| Paperclip | [GitHub](https://github.com/paperclipai/paperclip) | 多 Agent 管理及组织协作参考 |
| Agent Skills | [规范](https://github.com/agentskills/agentskills) | SKILL.md 标准与可移植资产 |
| ClawHub | [GitHub](https://github.com/openclaw/clawhub) | Skill Registry、发布、安装、版本 |
| agentgateway | [GitHub](https://github.com/agentgateway/agentgateway) | LLM/MCP Gateway、工具聚合、OAuth |
| LiteLLM | [GitHub](https://github.com/BerriAI/litellm) | 多模型代理、虚拟 Key、用量、限额 |
| APISIX | [GitHub](https://github.com/apache/apisix) | 企业 API/AI 网关、路由与插件 |
| Envoy | [GitHub](https://github.com/envoyproxy/envoy) | 入站/出站代理、访问控制集成 |
| OpenBao | [GitHub](https://github.com/openbao/openbao) | 凭证管理、租约、动态凭证与轮换 |
| OPA | [GitHub](https://github.com/open-policy-agent/opa) | 策略决策引擎 |
| SPIRE | [GitHub](https://github.com/spiffe/spire) | 工作负载身份管理 |
| OpenTelemetry | [官网](https://opentelemetry.io/) | Trace、Metrics、Logs 标准 |
| Langfuse | [GitHub](https://github.com/langfuse/langfuse) | Agent Trace、成本、数据集、评测 |
| Promptfoo | [GitHub](https://github.com/promptfoo/promptfoo) | 回归评测、安全评测与 CI |
| Inspect AI | [GitHub](https://github.com/UKGovernmentBEIS/inspect_ai) | 任务级评测、工具执行与 benchmark |

选型说明：截至前序调研，Daytona 公开核心仓库自 2026 年 6 月起停止维护、核心开发转向私有仓库，不建议直接作为新建自托管平台首选；实际采用前重新核验项目维护状态和许可证。所有参考项目均未在本次需求整理中进行源码审计与性能压测。

## 12. 最终交付判断

构建企业级 Agent Infra 的第一步不是构建完整的 HClaw，而是让一个真实 Agent 能在多个 Runtime 之间可靠地创建会话、执行任务、恢复上下文、回收资源，并通过测试证明状态和数据没有丢失或串用。

**采用全栈 TypeScript，优先建设 Agent Control Plane + Agent Server，Web 复用 assistant-ui；以可独立运行、可恢复、可测试的最小闭环为交付目标，逐步按实际需求演进。**

### 版本变更记录

- V0.2（2026-12-23）：独立项目定位；统一 TypeScript；PostgreSQL 轻量调度；Docker Compose 固定多实例；新增 Web 模块、assistant-ui 集成、REST/SSE 契约和 Web 验收；企业集成移出 V1。
- V0.1：基于 HClaw 的企业级目标架构、模块与开源候选、Session/Run 生命周期及验收需求。
