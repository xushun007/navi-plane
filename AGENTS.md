# AGENTS.md

## 项目目标

构建 NaviPlane：轻量、独立、可扩展的 Agent Infra，重点保障 Session 与 Run 的可靠执行。
架构变更前阅读 `enterprise-agent-infra-requirements.md`。
优先完成当前里程碑，不提前实现未经验证的需求。

## 架构规范

- 使用 TypeScript 严格模式和 pnpm Workspace。
- Web：React、Vite、assistant-ui、shadcn/ui。
- Control Plane：Fastify、PostgreSQL、Drizzle ORM、Zod。
- Agent Server：Fastify、Claude Agent SDK；通过 Adapter 封装 Harness 特有逻辑。
- 使用 REST 和 SSE，在 `packages/protocol` 中共享经过校验的协议类型。
- Session、Run 与 Runtime 生命周期分离；PostgreSQL 是状态的唯一权威来源。
- V1 使用 Docker Compose 独立运行，未经确认不引入 Redis、外部 MQ、Kubernetes、自研 Harness 或企业特有依赖。
- 优先复用成熟组件和简单实现，避免过度设计与过早抽象。
- 修改 Run 调度、租约、取消或恢复逻辑前，先阅读 [Run 可靠性红线与故障教训](./LESSSIONS.md)。

## 工程规范

- 保持模块职责单一、接口明确、依赖方向清晰。
- 优先保证代码可读性，函数短小、文件内聚；避免重复代码、不必要的抽象和无关重构。
- 校验外部输入，显式处理异常，避免不安全的类型转换和隐式 `any`。
- 必要时使用事务、幂等、执行租约；禁止并发写入同一 Session，拒绝失效执行实例的写入。
- 区分连接断开与 Run 取消；不承诺任意步骤断点恢复或工具调用 Exactly-once。
- 禁止提交真实凭证；隔离 Workspace、限制权限，并对日志、事件及 UI 中的敏感信息脱敏。

## 开发流程

1. 修改代码前，检查现有工程、相关需求与规范。
2. 复杂任务先明确实施计划和验收标准。
3. 以最小可用功能为单位开发，遵循已有工程约定。
4. 同步补充测试和文档。
5. 执行相关 Lint、类型检查、测试及构建；如实报告失败和未验证的内容。

使用 Vitest 进行单元及集成测试，使用 Playwright 进行 Web 端到端测试。自动化测试优先使用确定性的 Fake Harness，关键 SDK 能力须单独进行真实集成验证。

## Git 规范

- 每个独立功能点或缺陷修复一次 Commit，保持提交小而清晰。
- Commit Message、Issue 和 PR 均使用英文。
- 提交信息明确描述变更内容，例如 `feat: persist session metadata`。
- 不混入无关修改；未经授权，不重写共享历史、推送代码或创建 PR。

## 完成标准

满足验收标准、通过相关检查、更新必要文档，并说明已知限制。不得以 Mock 测试成功替代真实集成验证。
