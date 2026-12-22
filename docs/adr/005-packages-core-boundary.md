# ADR-005: packages/core 平台无关边界

## Status

Accepted

## Context

核心业务逻辑分散在 `src/`（与 VS Code API 紧耦合）和 `packages/core/`（平台无关）两个位置。这导致：

- CLI 环境无法复用 `src/` 中的核心逻辑
- Web 端和 headless 服务器需要重复实现
- 测试 `src/` 中的逻辑需要 mock 整个 VS Code API

`packages/core` 作为 monorepo 中的独立包，理论上应该包含所有平台无关的业务逻辑。

## Decision

`packages/core` 严格执行以下边界规则：

**硬性约束：**

1. `packages/core/src/` 下禁止 `import "vscode"` 或 `from "vscode"`
2. 所有 VS Code API 依赖通过接口注入（依赖反转原则）
3. ESLint 规则 `no-restricted-imports` 在 CI 中强制执行

**当前包含的主要模块（2026-12-21 核对 `packages/core/src/`）：**

- `shared/` — 工具分组与别名、日志、模式等通用定义
- `auto-approval/` — 自动审批规则
- `security/` — 网络访问保护与安全指标
- `custom-tools/` — 自定义工具注册与序列化
- `providers/` — Provider 相关的公共数据
- `assistant-message/`、`message-utils/`、`message-queue/`、`stream/` — 消息与流处理
- `task/`、`task-history/`、`storage/` — 任务辅助逻辑与持久化
- `errors/`、`events/`、`feature-flags/`、`prefetch/`、`debug-log/` — 基础设施

API handler 实现、工具执行、提示词组装以及 `ignore` / `protect` 控制器仍在 `src/` 中，尚未迁入本包。

**迁移策略：**

- 新功能优先放入 `packages/core`
- `src/` 中现有的平台无关逻辑逐步迁移
- 需要 VS Code API 的功能通过接口抽象，`src/` 提供 VS Code 实现

## Consequences

**正向：**

- CLI/web/headless 环境可直接引用 `packages/core`
- 核心逻辑的单元测试无需 mock VS Code API
- 包体积更小，可独立发布和版本管理
- 清晰的架构边界降低新开发者的认知负荷

**负向：**

- 部分现有逻辑需要接口化改造才能迁移
- 接口抽象可能引入额外的间接层和性能开销
- 需要维护两套构建配置（core 包 + 扩展主包）
- 某些 VS Code API（如 `vscode.workspace`）的抽象成本较高
