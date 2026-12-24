# 架构与功能参考

本页从根 README 拆出，保留已核对的模块与交互说明。文中的 `src/`、`packages/` 等代码路径均从仓库根目录起算。

返回[文档导航](../README.md)。

## 架构与交互图示

下列示意图用于与文字说明对照阅读。GitHub、VS Code 内置 Markdown 预览及多数文档站点支持 **Mermaid** 渲染；若阅读器不渲染图表，可对照图中节点名称在仓库中搜索对应模块。

### 界面布局（侧栏 + 编辑区）

扩展主界面挂在活动栏，与编辑器、终端、问题面板等并列，形成"左对话、右代码"的常见工作布局：

```
┌──────────────────────────────────────────────────────────────────────┐
│  VS Code / Cursor 窗口                                                │
│  ┌──┐ ┌────────────────────────────────┬─────────────────────────────┐ │
│  │≡ │ │  资源管理器 / 搜索 / …          │  编辑器（源码、Diff）        │ │
│  │█ │ │                                │                             │ │
│  │… │ │                                │  终端 / 调试 / 问题         │ │
│  └──┘ ├────────────────────────────────┴─────────────────────────────┤ │
│       │  NJUST_AI：对话 · 模式 · 工具审批 · 历史 · 设置（Webview）   │ │
│       └──────────────────────────────────────────────────────────────┘ │
└──────────────────────────────────────────────────────────────────────┘
        █ = 本扩展活动栏入口；侧栏可「在编辑器中打开」变为独立标签页
```

### 运行时逻辑分层

从进程边界看，**Webview 与 Extension Host 分离**；Host 内 **ClineProvider → Task** 串联 UI、模型与各类服务：

```mermaid
flowchart TB
  subgraph UI["呈现层"]
    W["webview-ui（React）"]
    VSC["VS Code：编辑器·终端·内置 Chat"]
  end
  subgraph Host["扩展宿主 Extension Host"]
    CP["ClineProvider / WebviewHost"]
    MR["WebviewMessageRouter"]
    TK["Task"]
    PR["api/providers"]
  end
  subgraph Svc["服务层 services/"]
    MCP["McpHub · RooToolsMcpServer"]
    IDX["code-index · tree-sitter"]
    CA["cloud-agent"]
    SK["SkillsManager"]
    CJ["cangjie-lsp · cjpm · debug"]
    OTH["checkpoints · run-code · web-search · ripgrep"]
  end
  W <-->|"postMessage"| CP
  CP --> MR
  MR --> TK
  TK --> PR
  TK --> MCP
  TK --> IDX
  TK --> CA
  TK --> SK
  TK --> CJ
  TK --> OTH
  VSC -->|"LM Tools / Chat Participant"| TK
```

### 本地模型模式：一轮对话与工具闭环

用户输入经 Webview 进入 **Task**，模型返回工具调用时在 UI 上审批（若未自动批准），执行结果再作为消息喂回模型，直至结束或中断：

```mermaid
sequenceDiagram
  participant U as 用户
  participant WV as Webview
  participant CP as ClineProvider
  participant TK as Task
  participant API as Provider API
  participant EX as 工具执行层
  U->>WV: 输入与附件
  WV->>CP: 消息
  CP->>TK: 启动/续写任务
  TK->>API: 流式请求（含系统提示与历史）
  API-->>TK: 文本 / 工具调用
  TK->>WV: 更新 UI
  opt 需审批
    WV->>U: 展示工具与参数
    U->>WV: 批准/拒绝
  end
  TK->>EX: 执行
  EX-->>TK: 结果或错误
  TK->>API: 下一轮（带工具输出）
  API-->>TK: 继续或完成
  TK->>TK: 保存完成声明与系统验证事实（适用时）
  TK->>WV: 交付摘要、验证状态与检查点
```

### Cloud Agent：延期协议循环

REST 模式开启 `deferredProtocol` 时，**推理在服务端**，**读写与命令在本地**；多轮 `start` / `resume` 直到状态为完成或达迭代上限（默认 50 轮），可选 compile 反馈闭环。MCP 模式不走客户端 deferred 循环，见 [Cloud Agent MCP 协议](../../AGENTS.md#cloud-agent-mcp-协议)。

```mermaid
flowchart LR
  subgraph Local["本机 VS Code"]
    T[Task]
    B[CloudAgentOrchestrator]
    X[本地工具桥 executeDeferredToolCall]
  end
  subgraph Remote["Cloud Agent 服务"]
    H[GET /health]
    S[POST deferred/start]
    R[POST deferred/resume]
    C[POST /v1/run/compile 可选]
    W[workspace_ops 可选]
  end
  T --> B
  B --> H
  B --> S
  S -->|pending_tools| X
  X -->|结果| B
  B --> R
  R -->|仍 pending| X
  R -->|done| T
  B -.->|可选| C
  B -.->|可选| W
```

### 代码索引流水线

文件变更触发扫描 → tree-sitter 解析分块 → 嵌入模型向量化 → 写入 Qdrant；自然语言查询经相同嵌入模型向量化后近邻检索，供 **codebase_search** 与 **njust_ai_codebaseSearch** 使用：

```mermaid
flowchart TD
  A[工作区文件变更] --> B[扫描与过滤 .gitignore / .rooignore]
  B --> C[Tree-sitter 多语言 AST 分块]
  C --> D[Embedder 嵌入模型]
  D --> E[Qdrant 向量存储]
  F[自然语言查询] --> D
  D --> G[近邻检索]
  E --> G
  G --> H[Agent / LM 工具]
```

### 仓颉语言支持与 AI 协同

**.cj 文件**由语言包与 LSP 提供传统 IDE 能力；**Cangjie Dev 模式**约束 Agent 工具范围与提示词，可与 **Skills** 中的仓颉语料联动，LSP 状态栏提供连接状态与 SDK 版本信息：

```mermaid
flowchart TB
  subgraph IDE["仓颉 IDE 能力"]
    L[TextMate 语法 · 片段]
    P[cjpm 任务 · cjc 问题匹配]
    S[LSP 补全/跳转/悬停/重命名/文档符号/折叠]
    F[cjfmt · cjlint]
    T[测试 CodeLens：运行/调试]
    D[Cangjie Debug / cjdb · cjprof 性能分析]
  end
  subgraph AI["NJUST_AI AI"]
    M[Cangjie Dev 模式]
    SK[Skills 加载 SKILL.md 仓颉文档]
  end
  L --> M
  P --> M
  S --> M
  F --> M
  T --> M
  D --> M
  SK --> M
```

## 与上游 NJUST_AI 的主要差异

| 模块                 | 状态       | 说明                                                                                                                                                                                                                                                                                                                                   |
| -------------------- | ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 上游账号/组织/市集云 | 已移除     | 登录、组织管理、市集安装 MCP/Mode 等外部闭环                                                                                                                                                                                                                                                                                           |
| Marketplace          | 已移除     | 远程市集浏览与安装；MCP 改由界面与配置本地管理                                                                                                                                                                                                                                                                                         |
| Telemetry            | 已简化     | 默认仅写入本地文件；配置 `njust-ai.errorReporting.endpoint` 且未关闭遥测时，才向该地址上报事件                                                                                                                                                                                                                                         |
| Cloud Agent（REST）  | 保留并增强 | 连接自建或内网服务；`njust-ai.cloudAgent.*` 配置服务端 URL、API Key、延期协议（deferred/start → resume 循环 + compile 反馈闭环）、远程 workspace 写操作等                                                                                                                                                                              |
| 仓颉语言与工具链     | 定制增强   | 语法/片段、`cjpm` 任务、`cjc` 问题匹配、LSP、cjfmt/cjlint 格式化与诊断、测试 CodeLens、cjdb 调试适配、cjprof 性能分析、SDK 安装引导、Learned Fixes 经验修复系统                                                                                                                                                                        |
| MCP 子系统           | 保留并增强 | `McpHub` 管理多服务器（stdio / SSE / streamable HTTP 三种传输）、内置 `RooToolsMcpServer`（HTTP 暴露本地工具）、并发连接管理、资源同步                                                                                                                                                                                                 |
| Modes 系统           | 保留并扩展 | 7 个内置模式：**Cloud Agent**（远程推理+本地工具）、**Architect**（规划/规格/任务拆解，含 Spec-Driven Workflow）、**Code**（编码含算法/数据结构专项指导）、**Ask**（问答/分析）、**Debug**（系统诊断）、**Cangjie Dev**（仓颉全栈含 cjpm/cjc 工作流与语料检索）、**Orchestrator**（子任务编排跨模式协调）；支持 `.roomodes` 自定义覆盖 |
| Skills               | 保留       | 从工作区（`.njust_ai/skills` 等）与全局目录发现 `SKILL.md`，支持 frontmatter 元数据、模式路由（`skills-{mode}/`）、同名优先级覆盖                                                                                                                                                                                                      |
| 代码索引             | 保留并增强 | 多工作区单例管理，tree-sitter 35+ 语言 AST 分块，嵌入管道 + Qdrant 向量存储，增量更新与缓存管理                                                                                                                                                                                                                                        |
| Checkpoints          | 保留       | 影子副本快照与回滚，支持 `.rooignore` 排除规则                                                                                                                                                                                                                                                                                         |
| MemRL 记忆系统       | 全新增加   | 四层记忆架构（STM / Episodic / LTM / 嵌入适配层），持久化存储于 `.njust_ai/memories/`，向量检索 + Q 值更新 + LLM 提炼仓颉语法规律卡片，跨任务累积经验                                                                                                                                                                                  |

## 插件功能模块详解

以下按运行时架构说明各模块实现细节。实现分布在 `src/core/`、`src/services/`、`webview-ui/`；共享类型在 `packages/types/`。

### 1. UI 与交互（Webview）

- **WebviewHost**（`src/core/webview/WebviewHost.ts`）：Webview 生命周期管理入口，负责 `resolveWebviewView`、面板状态与消息路由委托。
- **WebviewMessageRouter**（`src/core/webview/WebviewMessageRouter.ts`）：将来自 UI 的大量消息按类型分发到对应 handler，替代早期巨型 switch-case。
- **ClineProvider**（`src/core/webview/ClineProvider.ts`）：Webview 宿主与全局状态粘合层。注册命令、维护当前 Task 引用、初始化 MCP/Skills 等服务，提供 `postMessageToWebview` 等 UI 通知方法。
- **Webview 生命周期**（`src/core/webview/ClineProviderWebviewLifecycle.ts`）：管理 Webview 面板、可见性变化与状态恢复。
- **前端工程**：`webview-ui/` 为 React + Vite 应用，使用 Radix UI 原语与 Tailwind CSS。通过 `postMessage` 与 Extension Host 双向通信。组件按功能分层：`components/chat/`（对话流、消息渲染、工具审批）、`components/settings/`（Provider 配置、MCP、索引等设置页）、`components/modes/`（模式选择与编辑）、`components/history/`（任务历史列表与恢复）。
- **ContextProxy**（`src/core/config/ContextProxy.ts`）：扩展内设置代理，协调 ExtensionContext 的全局状态与 SecretStorage 缓存，供界面和任务读取配置。
- **设置缓冲**（`webview-ui/src/components/settings/SettingsView.tsx`）：输入绑定本地 `cachedState`，用户保存后再写入正式配置。

### 2. 任务核心与消息管线

任务系统按执行、生命周期、消息及验证职责拆分，核心模块包括：

- **Task**（`src/core/task/Task.ts`）：任务主入口与协调器，持有 `TaskExecutor`、`ToolExecutionOrchestrator`、`TaskMessageManager` 等子模块引用。负责组装系统提示、管理消息历史、调度 API 请求循环。
- **TaskExecutor**（`src/core/task/TaskExecutor.ts`）：LLM 对话循环与流式响应处理，包含 `recursivelyMakeClineRequests`（主循环）和 `attemptApiRequest`（单次请求）；消息展示由 Task 委托给独立模块。
- **TaskLifecycleHandler**（`src/core/task/TaskLifecycleHandler.ts`）：任务恢复、中止及退出状态协调。
- **TaskLifecycle**（`src/core/task/TaskLifecycle.ts`）：任务恢复时的历史消息清理（`cleanHistoryForResumption`）、恢复提问类型判断、子任务预算检查等工具函数。
- **TaskMessageManager**（`src/core/task/TaskMessageManager.ts`）：消息历史的增删、合并、去重、上下文窗口预算管理。
- **TaskToolHandler**（`src/core/task/TaskToolHandler.ts`）：工具调用的参数解析、审批流程编排、结果回写消息历史。
- **ToolExecutionOrchestrator**（`src/core/task/ToolExecutionOrchestrator.ts`）：工具执行编排器，负责并发控制、依赖图调度、流式提前执行（eager streaming execution）等。
- **TaskMetrics**（`src/core/task/TaskMetrics.ts`）：Token 用量、成本、工具调用次数等指标收集。
- **TaskStreamProcessor**（`src/core/task/TaskStreamProcessor.ts`）：处理流式响应的增量解析与 UI 增量更新。
- **TaskRequestBuilder**（`src/core/task/TaskRequestBuilder.ts`）：组装 API 请求体（消息列表、系统提示、模型参数）。
- **TaskStateMachine**（`src/core/task/TaskStateMachine.ts`）：`TaskState` 枚举（IDLE、PREPARING、STREAMING、PROCESSING_TOOLS、COMPACTING、RECOVERING_MAX_TOKENS、WAITING_APPROVAL、COMPLETED、ERROR）与状态迁移验证。
- **TaskStackManager**（`src/core/webview/TaskStackManager.ts`）：维护任务栈，协调任务切换和清除。
- **CloudAgentOrchestrator**（`src/core/task/CloudAgentOrchestrator.ts`）：Cloud Agent 模式的完整编排器。通过 `ICloudAgentHost` 接口与 Task 解耦，管理 deferred 延期协议的全部循环（health check → start → tool execution → resume → … → done/abort）、compile 反馈闭环、workspace_ops 应用。
- **ApiRequestHandler**（`src/core/task/ApiRequestHandler.ts`）：API 请求的构造、发送、错误分类与重试策略。
- **ModelFallback**（`src/core/task/ModelFallback.ts`）：模型回退状态机（失败计数、切换、回退状态），由 `src/api/fallbackApiHandler.ts` 的 `FallbackApiHandler` 驱动；Task 通过 `buildTaskApiHandler`（`src/core/task/taskApiHandler.ts`）从当前 Provider Profile 的 `fallbackProvider` / `fallbackConfig`（`@njust-ai/types` 递归 schema）自动接线。
- **ErrorRecoveryHandler**（`src/core/task/ErrorRecoveryHandler.ts`）：任务级错误恢复策略（上下文过长自动压缩、连续错误计数与熔断等）。
- **SubTaskContextBuilder**（`src/core/task/SubTaskContextBuilder.ts`）与 **TaskResultAggregator**：Orchestrator 模式下子任务的上下文构建与结果汇总。
- **CangjieRuntimePolicy**（`src/core/task/CangjieRuntimePolicy.ts`）：Cangjie Dev 模式专项策略（工程检测、编译流程等）。
- **PersistentRetry**（`src/core/task/PersistentRetry.ts`）：持久化重试配置管理。
- **TaskBoard**（`src/core/task/TaskBoard.ts`）：任务看板功能（任务创建、列表、状态更新）。

### 3. 模式（Modes）与提示词

- **内置模式定义**（`packages/types/src/mode.ts` 中 `DEFAULT_MODES`）：
    - **☁️ Cloud Agent**（`cloud-agent`）：默认模式。远程推理 + 本地工具执行，通过 CloudAgentOrchestrator 驱动。
    - **🏗️ Architect**（`architect`）：技术规划与任务拆解，含 Spec-Driven Workflow（Phase 0 环境检测 → Phase 1 规格 → Phase 2 技术方案 → Phase 3 任务清单），支持 `.specify/` 与 `/plans/` 两种输出目录。
    - **💻 Code**（`code`）：编码实现，含算法/数据结构专项指导（范式归类 → 思路与不变量 → 边界清单 → 代码 → 验证建议 → 自检三问）、Spec-Driven Implementation 工作流、主题式学习工作流等。
    - **❓ Ask**（`ask`）：技术问答与代码分析，只读 + MCP 工具集。
    - **🪲 Debug**（`debug`）：系统化诊断——提出 5-7 种可能原因 → 沉淀 1-2 种 → 加日志验证 → 确认后再修复。
    - **🦎 Cangjie Dev**（`cangjie`）：仓颉工程识别、SDK 检测、代码修改与完成前构建/测试验证，结合 CangjieCorpus 检索及 Learned Fixes；只检查任务限制写入。
    - **🪃 Orchestrator**（`orchestrator`）：复杂任务拆解为子任务，通过 `new_task` 工具委托到不同模式执行。
- **工具组（Tool Groups）**（`packages/core/src/shared/tools.ts` 中 `TOOL_GROUPS`）：`read`（读文件/搜索/列表）、`edit`（写文件/打补丁/编辑）、`command`（终端执行、网页抓取等）、`mcp`（MCP 工具）、`modes`（切换模式与子任务，始终可用）。每种模式绑定不同组。
- **自定义模式**：用户可通过模式页面、全局 `custom_modes.yaml` 或项目根目录 `.roomodes`（YAML）定义新模式或覆盖内置模式；同名时项目配置优先。
- **提示词引擎**（`src/core/prompts/`）：`SYSTEM_PROMPT()` 为单一入口，按优先级分层（0-4）组装：角色定义 → 工具说明 → 模式指令 → 用户/工作区规则 → 环境上下文。规则来源包括 `AGENTS.md`（及 `AGENTS.local.md`）、`.njust_ai/rules/`、`.njust_ai/rules-{mode}/`，以及旧式 `.roorules` / `.clinerules`，由 `src/core/prompts/services/RuleFileManager.ts` 加载。
- **仓颉提示词**（`src/core/prompts/sections/cangjie-context.ts`）：动态注入仓颉语法速查、CangjieCorpus 绝对路径、Learned Fixes 经验修复记录、运行时诊断映射。
- **上下文压缩**（`src/core/condense/`）：5 层上下文压缩策略，自动检测并压缩超长对话历史。
- **提示词缓存破裂检测**（`src/core/prompts/promptCacheBreakDetection.ts`）：监控 Anthropic prompt cache 命中率并在破裂时告警。

### 4. AI 模型接入（Providers）

- **统一接口**：`ApiHandler` 接口（`src/api/interfaces/`）定义 `createMessage()` 返回 `ApiStream`（AsyncGenerator），所有 Provider 实现此接口。
- **Provider 工厂**：`buildApiHandler()`（`src/api/index.ts`）根据 `apiProvider` 字段实例化对应 handler。当前注册 30 个提供商（不含测试用的 `fake-ai`），以 `register-all.ts` 为准。
- **注册表**（`src/api/registry/`）：`providerRegistry` 管理 Provider 工厂与 Token 计数策略；统一注册入口为 `src/api/providers/register-all.ts`，未注册或重复注册会明确报错。
- **模型目录**（`src/api/providers/fetchers/modelCache.ts`）：按连接身份缓存模型目录，刷新失败采用短暂退避；手动刷新可绕过退避。目录信息、静态回退和用户覆盖由 `resolveModelInfo.ts` 合并，目录不可用不等于模型不存在。
- **流处理**：`ApiStream` 为统一的 AsyncGenerator 流，各 Provider 的 `src/api/transform/` 下格式转换器（如 `openai-format.ts`、`gemini-format.ts`、`bedrock-converse-format.ts` 等）将原生响应转为统一流事件。
- **已实现 Provider**：Anthropic（含 Vertex）、OpenAI（原生 + Responses API）、Google Gemini、AWS Bedrock、DeepSeek、Mistral、Ollama、LM Studio、OpenRouter、Fireworks、xAI、SambaNova、Vertex AI、Baseten、Moonshot、LiteLLM、Requesty、Unbound、VSCode LM API、Vercel AI Gateway、Z.AI、Minimax、[百炼（Alibaba Cloud Model Studio）](https://help.aliyun.com/zh/model-studio/compatibility-of-openai-with-dashscope)、Qwen Code、[火山引擎（Volcengine）](https://docs.volcengine.com/docs/ark/compatible-with-openai-sdk)、GLM（智谱）、MiMo（含 Token Plan）、OpenAI Codex、NJUST_AI 代理。
- **重试机制**（`src/api/retry/`、`src/core/task/TaskRetryHandler.ts`）：模型准备与推理错误分类处理，支持取消和有界重试；鉴权错误或预算耗尽会停止自动重试，人工重试确认不会被自动批准绕过。
- **模型回退**（`src/api/fallbackApiHandler.ts` 中 `FallbackApiHandler`）：仅首个流式 chunk 之前的数据错误计入连续失败；达到阈值后下一次 `createMessage` 切换到该 Profile 的 `fallbackProvider`，成功后不自动回切；Task 新建或切换配置时重建 handler 即重置回退状态，链耗尽通过 `task.say` 通知用户。备用 Provider 自身嵌套的 fallback 在接线时被移除，防止无限递归。
- **索引嵌入独立 Provider**：代码索引模块使用独立的嵌入模型与端点配置（`src/services/code-index/embedders/`），可与对话模型完全分离。
- **Token 计数**：默认使用 tiktoken，部分 Provider 提供原生 token 计数实现（`src/shared/cost.ts` 等）。

### 5. 工具系统

- **ToolRegistry**（`src/core/tools/ToolRegistry.ts`）：集中式工具注册表，基于 Map 实现。支持别名解析（从 `TOOL_ALIASES` 常量 + 各工具自定义别名）、条件注册（`registerConditional`，按运行时条件决定可用性）、缓存查询（并发安全工具集、检查点工具集等）。
- **BaseTool**（`src/core/tools/BaseTool.ts`）：所有工具的抽象基类，定义 `name`、`aliases`、`inputSchema`、`execute()`、`handle()`、`isConcurrencySafe()`、`requiresCheckpoint` 等标准接口。
- **ToolDependencyGraph**（`src/core/tools/ToolDependencyGraph.ts`）：工具依赖图，支持传递中止——当某个工具失败时自动中止依赖它的后续工具。
- **AdaptiveConcurrencyController**（`src/core/tools/AdaptiveConcurrencyController.ts`）：自适应并发控制，按 `BaseTool.handle` 上报的真实执行时长与失败率自调并发；record/release 对称，取消或失败不会泄漏槽位。
- **StreamingToolExecutor**（`src/core/tools/StreamingToolExecutor.ts`）：流式工具提前执行（eager streaming execution），对自动批准的并发安全工具在流未结束时即开始执行。每个 Task 通过 `task.toolExecution.streamingExecutor` 持有独立实例（由 `ToolExecutionOrchestrator` 组装）。
- **ConcurrentToolExecutor**（`src/core/tools/ConcurrentToolExecutor.ts`）：工具批量并发执行器。
- **ToolHookManager**（`src/core/tools/ToolHookManager.ts`）：工具前后置钩子（pre/post hooks）。
- **ToolRepetitionDetector**（`src/core/tools/ToolRepetitionDetector.ts`）：检测模型是否陷入工具调用死循环。
- **参数验证**：`toolParamValidator.ts` 与 `DualSchemaAdapter.ts` 提供统一的 Zod Schema 参数校验。
- **工具列表**（`registerAllTools.ts` 注册 37 个常驻工具，另有按条件注册的 `WorktreeTool`）：
    - **文件操作**：`ReadFileTool`、`WriteToFileTool`、`EditTool`（search/replace）、`ApplyPatchTool`、`ListFilesTool`、`GlobTool`。旧工具名 `edit_file`、`search_and_replace`、`search_replace` 是 `edit` 的别名，`apply_diff` 是 `apply_patch` 的别名，`write_file` 是 `write_to_file` 的别名（`TOOL_ALIASES`）
    - **搜索**：`GrepTool`（ripgrep 正则搜索）、`SearchFilesTool`（含语义搜索参数）、`CodebaseSearchTool`（向量语义搜索）、`ToolSearchTool`（工具描述检索）
    - **终端**：`ExecuteCommandTool`（含超时、allowed/denied 命令白名单黑名单；终端与 guarded-host 两条路径统一走 `assertCommandSecurity`——命令替换 `$( )`/反引号/`${}` 对所有来源一律拒绝，远程来源（mcp/cloud-agent）额外拒绝命令串联/管道/重定向）、`ReadCommandOutputTool`
    - **任务管理**：`TaskCreateTool`、`TaskGetTool`、`TaskUpdateTool`、`TaskListTool`、`TaskOutputTool`、`TaskStopTool`、`NewTaskTool`（子任务委派）
    - **Web**：`WebFetchTool`（抓取网页转 markdown）、`WebSearchTool`（Tavily API 联网搜索）、`GenerateImageTool`
    - **交互**：`AskFollowupQuestionTool`、`AttemptCompletionTool`、`SwitchModeTool`、`SendMessageTool`
    - **MCP 与 Agent**：`UseMcpToolTool`、`accessMcpResourceTool`、`AgentTool`
    - **Skill**：`SkillTool`（按名称加载 SKILL.md 到上下文）
    - **杂项**：`LSPTool`（LSP 查询）、`RunSlashCommandTool`、`BriefTool`、`SleepTool`、`ConfigTool`、`NotebookEditTool`、`WorktreeTool`、`UpdateTodoListTool`
- **权限系统**（`src/core/tools/permissions/`）：分层规则引擎 + 可插拔分类器链。规则动作为 `allow` / `deny` / `ask`，权限模式为 `default` / `auto` / `bypass` / `ask`；`bypass` 下显式 `deny`、`ask` 规则仍然生效，删除、提交和不可逆命令（`packages/core/src/auto-approval/commandPolicy.ts`）仍需确认；分类器默认关闭，开启后在 `bypass` 下也生效。Task 创建时通过 `createTaskPermissionEngine`（`permissionEngineConfig.ts`）读取 workspace `njust-ai.permissionRules` / `njust-ai.permissionClassifierEnabled`；配置非法时整体 fail-closed 为“所有工具都需询问”，权限模式刷新失败同样降级为 `ask`。
- **自动批准**（实现位于 `packages/core/src/auto-approval/`，由 `src/core/auto-approval/` 引入）：扩展设置界面中的 `alwaysAllow*` 开关控制哪些操作可跳过审批，快捷键 `Ctrl+Alt+A`（macOS `Cmd+Alt+A`）快速切换策略。

### 6. MCP 子系统

- **McpHub**（`src/services/mcp/McpHub.ts`）：MCP 子系统核心。管理多服务器配置的完整生命周期：配置解析（`mcpServers`，全局 `mcp_settings.json` + 项目级 `.njust_ai/mcp.json`）、三种传输协议建立（stdio 子进程、SSE、Streamable HTTP）、连接状态监听与自动重连、工具/资源/提示同步、错误处理与 UI 回调通知。
- **McpServerManager**（`src/services/mcp/McpServerManager.ts`）：`McpHub` 的单例管理，保证所有 Webview 共用一组 MCP 服务器。单个服务器的连接生命周期与工具刷新在 `McpHubConnectionLifecycle.ts`、`McpHubToolRefresh.ts` 等模块中。
- **内置 MCP Tools Server**（`src/services/mcp-server/`）：扩展内嵌的 HTTP MCP 服务（默认 `127.0.0.1:3100`），将本地工具能力（read_file、write_file、execute_command、search_files、list_files、codebase_search 等）以 MCP 协议暴露给外部 Agent 或 Cloud Agent 服务端调用。始终要求 Bearer token（首次启动自动生成，用命令“MCP 工具服务器：复制访问令牌”获取），并拒绝带 `Origin` 头的浏览器请求；支持 `0.0.0.0` 远程绑定。

### 7. Cloud Agent 子系统

- **CloudAgentClient**（`src/services/cloud-agent/CloudAgentClient.ts`）：HTTP 客户端，封装 `GET /health`、`POST /v1/run`、`POST /v1/run/deferred/start`、`POST /v1/run/deferred/resume`、`POST /v1/run/deferred/abort`、`POST /v1/run/compile`。
- **CloudAgentOrchestrator**（`src/core/task/CloudAgentOrchestrator.ts`）：编排器。通过 `ICloudAgentHost` 接口与 Task 解耦，管理完整的 deferred 延期协议循环（start → 解析 pending_tools → 本地执行 → resume → 循环直到 done，最多 50 轮且总时长不超过 120 秒，见 `deferredConstants.ts`）。
- **executeDeferredToolCall**（`src/services/cloud-agent/executeDeferredToolCall.ts`）：本地工具桥接。将服务端下发的 MCP 式工具调用名（如 `read_file`、`write_file`、`apply_diff`、`list_files`、`search_files`、`execute_command`）映射到扩展内真实实现。写入和命令始终逐次审批；读取类工具由 `confirmDeferredReadTools` 控制（默认 `true`），敏感文件一律拒绝（`sensitivePath.ts`）。
- **Workspace 操作**：`parseWorkspaceOps` / `applyCloudWorkspaceOps` 解析响应中的 `workspace_ops`（`write_file` / `apply_diff`）。`applyRemoteWorkspaceOps` 控制是否应用（默认 `true`），`confirmRemoteWorkspaceOps` 控制是否逐条人工确认（默认 `true`；设为 `false` 时改为整批确认一次）。
- **Compile 反馈闭环**：REST 模式可选 `POST /v1/run/compile` 让服务端编译；若失败则将编译错误作为消息喂给 Agent 迭代修复，受 `compileLoop.maxRetries`（默认 3）控制。远端编译结果不替代本地交付验证证据。
- **鉴权**：支持 device token（首次激活自动生成写入全局状态）和 X-API-Key（`cloudAgent.apiKey` 或环境变量 `CLOUD_AGENT_MOCK_API_KEY` / `NJUST_CLOUD_AGENT_API_KEY`）。
- **本地 Mock**：`src/test-cloud-agent-mock.mjs` 提供完整的本地测试服务。

### 8. 代码索引与语义搜索

- **CodeIndexManager**（`src/services/code-index/manager.ts`）：多工作区单例管理，按工作区文件夹维护独立索引实例（`Map<workspacePath, CodeIndexManager>`）。
- **CodeIndexOrchestrator**（`src/services/code-index/orchestrator.ts`）：协调扫描、解析、嵌入、存储的全流程。
- **扫描与过滤**：遍历工作区文件，遵循 `.gitignore`、`.rooignore` 规则，`maximumIndexedFilesForFileSearch` 限制文件数（默认 10000）。
- **Tree-sitter 解析**（`src/services/tree-sitter/`）：使用 `web-tree-sitter` + WASM 解析 35+ 语言，AST 级别提取有意义块（函数、类、方法等），支持 Tree-sitter queries 自定义。
- **嵌入**（`src/services/code-index/embedders/`）：可配置独立嵌入模型端点，支持批量嵌入（`embeddingBatchSize` 默认 60）。
- **向量存储**（`src/services/code-index/vector-store/qdrant-client.ts`）：使用 Qdrant 向量数据库存储与检索，支持增量更新。
- **搜索服务**（`src/services/code-index/search-service.ts`）：自然语言查询 → 向量化 → Qdrant 近邻检索 → 返回匹配块。
- **缓存管理**（`src/services/code-index/cache-manager.ts`）：减少重复嵌入与重建成本。
- **Tool 接入**：Agent 通过 `codebase_search` 工具调用；VS Code 内置模型通过 `njust_ai_codebaseSearch` LM Tool。

### 9. Skills 子系统

- **SkillsManager**（`src/services/skills/SkillsManager.ts`）：在全局目录（`~/.njust_ai/skills/`）和项目目录（`.njust_ai/skills/`）扫描 `SKILL.md` 文件。支持一般技能目录 `skills/` 和按模式分类的子目录 `skills-{mode}/`（如 `skills-cangjie/`）。支持符号链接。
- **前端解析**：`gray-matter` 解析 YAML frontmatter（`name`、`description`、`modeSlugs`、`version` 等元数据）。
- **去重策略**：同名 Skill 按来源优先级覆盖（项目优先于全局），`modeSlugs` 过滤仅匹配当前模式。
- **文件监听**：使用 `chokidar` 监听技能目录变更，自动重新发现。
- **运行时**：模型通过 `skill` 工具按名称加载正文注入对话上下文，用于仓颉文档、算法模板等长参考内容按需载入。
- **内置 Skill**（`src/bundled-skills/skills-cangjie/`）：扩展打包的仓颉技能文档。

### 10. 仓颉（Cangjie）语言工作台

- **语言注册**（`src/package.json` `contributes.languages`）：注册 `cangjie` 语言 ID，别名 "仓颉"、"cj"，扩展名 `.cj`。
- **TextMate 语法**（`src/syntaxes/cangjie.tmLanguage.json`）：完整的仓颉语言语法高亮。
- **代码片段**（`src/snippets/cangjie.json`）：常用代码模板。
- **cjpm 任务**（`src/package.json` `contributes.taskDefinitions`）：定义 `cjpm` 任务类型，支持 build/run/test/bench/clean/check/init/update/tree 子命令。通过 `CjpmTaskProvider` 集成到 VS Code Tasks 系统。
- **cjc 问题匹配**：解析编译器输出格式 `error/warning: ... ==> file:line:col:`，映射到 Problems 面板。
- **LSP 客户端**（`src/services/cangjie-lsp/`）：
    - `CangjieLspClient`：管理语言服务进程生命周期，支持 `CANGJIE_HOME` 环境变量与 `cangjieLsp.serverPath` 配置两种发现方式。延时启动策略（无 `.cj` 文件时推迟连接）。
    - 功能：补全（含自动导入开关 `disableAutoImport`）、跳转定义/类型定义/实现、查找引用、重命名、悬停类型信息、文档符号、代码折叠、文档高亮。
    - 状态栏：显示 "仓颉 LSP" 连接状态（idle/running/error）、SDK 版本（从 `cjc --version` 或宏展开获取）。
    - 编译守卫：`suppressLspErrorsAfterCjpmSuccessMs`——`cjpm build` 成功后短暂压制 LSP 重发的过期错误诊断。
- **格式化与诊断**：
    - `cjfmt`：保存时自动格式化（`cjfmt -f file.cj`），路径可由 `cangjieTools.cjfmtPath` 指定。
    - `cjlint`：保存时自动静态检查，路径可由 `cangjieTools.cjlintPath` 指定；`runLintAfterBuild` 控制构建后即运行诊断。
- **测试 CodeLens**（`CangjieTestCodeLensProvider`）：在 `@Test` / `@TestCase` 标注的测试函数上提供 **Run Test** / **Debug Test** CodeLens。
- **调试适配器**（`CangjieDebugAdapterFactory`）：对接 `cjdb`，提供 `cangjie` 调试类型。启动配置含 `preLaunchTask: cjpm: build`；开启设置 `njust-ai.cangjieTools.hotReload`（默认关闭）后，`.cj` 保存时自动重编译并发送 DAP hotReload。
- **性能分析**：`cjprof` 集成（命令 `Cangjie: Profile`）。
- **重构与模板命令**：`njust-ai.cangjieExtractFunction`（提取函数）、`njust-ai.cangjieMoveFile`（移动文件）、`njust-ai.cangjieInsertTemplate`（插入模板）。
- **经验修复**（Learned Fixes）：命令 `njust-ai.cangjieViewLearnedFixes` / `njust-ai.cangjieManageLearnedFixes` 管理 `.njust_ai/learned-fixes.json` 中的编译错误 → 修复映射，跨会话复用。
- **符号索引**：`CangjieSymbolIndex` 提供文件级定义引用（作为 LSP 的 fallback），可选 `useCjcAstForIndex` 使用 `cjc --dump-ast` 增强精度。
- **测试文件生成**：命令 `njust-ai.cangjieGenerateTestFile` / `njust-ai.cangjieCleanGeneratedTests` 生成与清理测试骨架。
- **SDK 验证**：`CangjieSdkSetup` 模块与命令 `njust-ai.cangjieVerifySdk` 引导 SDK 安装与版本检查。
- **MATLAB 支持**：语言注册（`.m`、`.mlx` 扩展名）与 Octave/MATLAB 可执行文件自动检测执行。

### 11. 编辑器与 Diff 集成

- **上下文菜单**：编辑器右键 **加入上下文**（`Ctrl+K Ctrl+A`）、**解释代码**、**改进代码**、**修复代码**；终端右键 **加入上下文**、**修复命令**、**解释命令**。
- **Diff 视图**：使用 `DIFF_VIEW_URI_SCHEME` 专用 URI 方案，`DiffViewProvider`（`src/integrations/editor/DiffViewProvider.ts`）管理逐块接受/拒绝交互。支持多种 diff 策略（`src/core/diff/strategies/`）。
- **Code Actions**：与 VS Code 灯泡菜单集成，通用动作由 `src/activate/CodeActionProvider.ts` 提供，仓颉动作由 `CangjieCodeActionProvider` / `CangjieRefactoringProvider` 提供。

### 12. 终端子系统

- **TerminalRegistry**（`src/integrations/terminal/TerminalRegistry.ts`）：统一管理 Agent 使用的 `RooTerminalProcess` 实例，避免与用户终端冲突。
- **OutputInterceptor**（`src/integrations/terminal/OutputInterceptor.ts`）：拦截终端输出，提取退出码与完整输出流。
- **命令安全**：`njust-ai.allowedCommands`（默认含 `git log`、`git diff`、`git show`）、`njust-ai.deniedCommands`、`commandExecutionTimeout`（默认 0 不限制）与 `commandTimeoutAllowlist`。
- **Shell 适配**：消息管线中可配置 PowerShell/Zsh 等行为（提示符设置、延迟配置等），减少输出解析误判。

### 13. Checkpoints（检查点）

- **RepoPerTaskCheckpointService**（`src/services/checkpoints/`）：在工具执行关键步骤创建文件影子副本。
- **ShadowCheckpointService**（`src/services/checkpoints/ShadowCheckpointService.ts`）：底层影子 Git 管理，支持 diff 对比与回滚。
- **规则过滤**：影子仓库使用 `src/services/checkpoints/excludes.ts` 生成排除规则，过滤构建产物、缓存、媒体和 LFS 文件；`.vscode-test/` 不进入快照，也不参与嵌套仓库检测。其他真实嵌套仓库即使被 `.gitignore` 忽略，仍会阻止存档，处理方法见[存档排障](../runbooks/007-checkpoints-disabled.md)。
- **Checkpoint UI**（`webview-ui/src/components/chat/checkpoints/`）：在对话中展示检查点，支持差异对比与一键回滚。

### 14. 联网搜索

- **WebSearchProvider**（`src/services/web-search/`）：集成 **Tavily** 搜索 API，`enableWebSearch` 开关 + `webSearchApiKey` 配置。
- **工具调用**：Agent 通过 `web_search` 工具发起搜索，获取网页摘要（title + snippet + URL），适合查询最新文档或 API 变更。

### 15. VS Code 内置 AI 集成（Chat / LM API）

- **Chat Participant**（`src/chat/ChatParticipantHandler.ts`）：注册 `@njust-ai` 参与者，子命令 `code`、`architect`、`ask`、`debug`、`plan`，与 VS Code 内置 Chat UI 协作。支持 `disambiguation` 自动路由。
- **LM Tools**（`src/chat/registerLMTools.ts`）：注册 6 个 LM Tool——`njust_ai_readFile`、`njust_ai_editFile`、`njust_ai_executeCommand`、`njust_ai_searchFiles`、`njust_ai_listFiles`、`njust_ai_codebaseSearch`——供支持工具调用的内置模型使用。
- **ChatStateSync**（`src/chat/ChatStateSync.ts`）：在适当时机将 Chat 侧状态与扩展侧状态对齐，避免双轨配置脱节。

### 16. 代码补全（Inline Completion）

- **InlineCompletionProvider**（`src/services/inline-completion/`）：编辑器行内补全功能，`alt+\` 手动触发或自动延迟触发（`triggerDelayMs` 默认 300ms）。支持仓颉增强补全（`enableCangjieEnhanced`，结合 LSP + 语法规则）。

### 17. 配置、迁移与国际化

- **ContextProxy**（`src/core/config/ContextProxy.ts`）：扩展内配置的单一可信来源，封装 `njust-ai.*` 全部设置项的读写。
- **迁移**：`migrateSettings` / `importSettings` 命令兼容旧键名与团队配置分发；`autoImportSettingsPath` 支持自动导入外部配置文件。
- **自定义存储路径**：`customStoragePath` 可将任务/状态数据存放到用户指定目录。
- **i18n**（`src/i18n/`）：基于 `i18next`，仅维护 **English（en）**、**简体中文（zh-CN）**、**繁體中文（zh-TW）** 三种语言。其他 VS Code 显示语言回退为英文。翻译文件按模块分拆：`common.json`、`tools.json`、`mcp.json`、`skills.json`、`embeddings.json`、`delivery.json`。Webview UI 端（`webview-ui/src/i18n/`）独立维护同步的翻译文件。

### 18. 对外 API 与杂项

- **Programmatic API**（`src/extension/api.ts`）：暴露 `NJUST_AIAPI` 接口——`startNewTask()`、`resumeTask()`、`sendMessage()`、`cancelCurrentTask()` 等。支持 `NJUST_AIAPI` 事件（taskStarted、taskCompleted、taskAborted 等，完整列表见 `packages/types/src/events.ts`）。
- **IPC 服务**（`packages/ipc/`）：基于 `node-ipc` 的 Unix Socket / Windows Named Pipe 跨进程通信，供外部进程集成。
- **运行代码**（`src/services/run-code/runCode.ts`）：`Ctrl+F5`（macOS `Cmd+F5`）按当前文件类型选择运行方式，侧栏与编辑器标题栏均有按钮入口。
- **URI 回调**：`handleUri` 处理 `vscode://` 协议 OAuth 回调（OpenRouter、Requesty 等）。
- **开发期网络**：调试模式下可初始化 HTTP(S) 代理（`initializeNetworkProxy`），适合企业环境抓包。
- **环境变量**：扩展安装目录下可选 `.env`，在 `activate` 阶段由 `dotenvx` 加载。
- **LaTeX 编译**：命令 `njust-ai.latexCompile`（`src/services/latex/latexCommands.ts`）集成 `latexmk` / `pdflatex`，编辑器标题栏按钮入口，成功后自动打开 PDF。

### 19. 安全机制

- **命令安全**：`allowedCommands` / `deniedCommands` 白名单黑名单、超时防护、超时白名单、`saveAllBeforeExecuteCommand`。
- **文件保护**：`RooProtectedController`（`src/core/protect/`）保护代理配置、Git 元数据与钩子、CI 工作流不被自动修改；`bypass` 下仍需确认，除非开启 `alwaysAllowWriteProtected`。
- **路径约束**：Cloud Agent workspace_ops 路径被约束在当前工作区内。
- **工具权限**：分层规则引擎，`bypass` 模式可跳过（需配合自动批准策略）。
- **MCP 认证**：内置 MCP Tools Server 始终要求 Bearer token；绑定本机时还会校验 `Host` 头。

### 20. MemRL 记忆系统

基于 [MemRL（arxiv:2601.03192）](https://arxiv.org/abs/2601.03192) 设计的四层跨任务记忆架构，持久化存储于 `.njust_ai/memories/`，让 Agent 在多次任务中积累仓颉编程经验。

#### 架构概览

```mermaid
flowchart TB
  subgraph Task["任务生命周期"]
    BR["beforeRun(taskId, intent)"]
    AR["afterRun(taskId, intent, summary, outcome)"]
  end
  subgraph Layers["四层记忆"]
    STM["SessionShortTermManager\n（per-task 对话窗口，内存）"]
    EP["EpisodicMemoryService\n（验证事实、任务摘要与向量，episodic.json）"]
    LTM["LongTermMemoryService\n（RuleCard 语法规律卡片，LLM 提炼，ltm_rules.json）"]
    EMB["MemoryEmbeddingAdapter\n（IEmbedder → MemRL 桥接）"]
  end
  subgraph Prompt["系统提示注入"]
    HINT["episodicHints — 相关历史经验"]
    RULE["ltmRules — 仓颉语法规律"]
    SSTM["stmSummary — 当前任务步骤"]
  end
  BR --> EMB
  EMB --> EP
  EP --> HINT
  LTM --> RULE
  STM --> SSTM
  HINT --> Prompt
  RULE --> Prompt
  SSTM --> Prompt
  AR --> EP
  AR --> LTM
  AR --> STM
```

#### 四层说明

- **SessionShortTermManager**（`src/services/memory/memrl/SessionShortTermManager.ts`）：按任务管理短期对话窗口，通过 `getStm(taskId).push()` 记录内容，任务结束后释放。
- **EpisodicMemoryService**（`src/services/memory/memrl/EpisodicMemoryService.ts`）：按 `taskId` 更新同一条经验，保存系统验证结论和用户验收状态。重复交付不会累加奖励；未知状态和无验证字段的旧条目不参与检索及提炼。同一存储文件的跨实例写入排队执行读、合并、写，避免互相覆盖。
- **LongTermMemoryService**（`src/services/memory/memrl/LongTermMemoryService.ts`）：从有明确验证结论的经验提炼 RuleCard，写入 `ltm_rules.json`；模型声明完成本身不能成为已验证成功的依据。
- **MemoryEmbeddingAdapter**（`src/services/memory/memrl/MemoryEmbeddingAdapter.ts`）：适配嵌入服务；没有可用嵌入时，检索能力受限。事实记录与具体奖励公式分开理解。

#### 生命周期接口（MemoryManager）

```typescript
// 任务开始前获取历史经验与规则
const { episodicHints, ltmRules } = await memoryManager.beforeRun(taskId, intentText)

// 任务执行中记录短期对话
memoryManager.getStm(taskId).push("assistant", experienceText)

// overall 与 acceptance 取自系统生成的 VerificationSummary
await memoryManager.afterRun(taskId, intentText, experienceText, {
	overall: verification.overall,
	acceptance: verification.acceptance,
})
```

#### 存储路径

| 文件                                | 内容                                                                               |
| ----------------------------------- | ---------------------------------------------------------------------------------- |
| `.njust_ai/memories/episodic.json`  | EpisodicEntry，含 taskId / verification / intent / embedding / stmSummary / qValue |
| `.njust_ai/memories/ltm_rules.json` | RuleCard 列表，含 topic / rule / examples / confidence                             |

> **接口与注入位置**：`src/services/memory/interfaces/IMemoryManager.ts` 定义当前接口，`src/core/prompts/sections/memrl-memory.ts` 格式化记忆上下文。实际任务由 `Task` 根据系统验证事实写入经验，不传入模型自行声明的成功奖励。

## 项目结构

```
├── src/                                # VS Code 扩展主体（src/package.json 为扩展清单）
│   ├── activate/                       # 扩展激活入口（onStartupFinished）
│   ├── api/                            # AI 模型接入层
│   │   ├── interfaces/                 # ApiHandler 统一接口
│   │   ├── providers/                  # Provider 实现（Anthropic、OpenAI、Gemini 等）
│   │   ├── registry/                   # Provider 注册表
│   │   ├── retry/                      # 指数退避重试框架
│   │   └── transform/                  # 各 Provider 响应格式统一转换
│   ├── chat/                           # VS Code Chat Participant（@njust-ai）与 LM Tools
│   ├── core/                           # 核心逻辑
│   │   ├── agent/                      # Agent 编排
│   │   ├── assistant-message/          # 模型输出解析（文本/推理/工具调用）
│   │   ├── auto-approval/              # 工具自动批准策略
│   │   ├── checkpoints/                # 影子检查点服务
│   │   ├── condense/                   # 5 层上下文压缩
│   │   ├── config/                     # ContextProxy 配置代理
│   │   ├── context/                    # 上下文错误处理
│   │   ├── context-management/         # 上下文窗口管理、截断与微压缩
│   │   ├── context-tracking/           # 文件上下文跟踪
│   │   ├── diff/                       # Diff 策略（multi-search-replace）
│   │   ├── environment/                # 环境信息收集
│   │   ├── errors/                     # 错误分类与重试记录
│   │   ├── events/                     # 任务事件总线
│   │   ├── feature-flags/              # 功能开关
│   │   ├── ignore/                     # RooIgnoreController
│   │   ├── mentions/                   # @mentions 支持
│   │   ├── message-manager/            # 消息管理
│   │   ├── message-queue/              # 用户消息排队
│   │   ├── prefetch/                   # 预取优化
│   │   ├── prompts/                    # 系统提示词引擎（分层组装、工具定义、缓存检测）
│   │   ├── protect/                    # 工作区文件保护
│   │   ├── security/                   # 安全检查
│   │   ├── stream/                     # 流式背压控制
│   │   ├── task/                       # 任务系统（Task、TaskExecutor、TaskLifecycle、
│   │   │                               #   ToolExecutionOrchestrator、CloudAgentOrchestrator 等）
│   │   ├── task-persistence/           # 任务消息持久化
│   │   ├── tools/                      # 工具系统（ToolRegistry、BaseTool、权限、并发控制等）
│   │   ├── verification/               # 仓颉交付验证（构建/测试事实、指纹、结论与验收）
│   │   └── webview/                    # Webview 宿主与消息路由（ClineProvider、WebviewHost、
│   │                                   #   WebviewMessageRouter 等）
│   ├── extension/                      # 对外 API（NJUST_AIAPI）
│   ├── i18n/                           # 国际化（en / zh-CN / zh-TW），i18next 驱动
│   ├── integrations/                   # VS Code 集成（编辑器 Diff、终端、诊断、主题、工作区）
│   ├── languages/                      # 语言配置（仓颉、MATLAB）
│   ├── services/                       # 后端服务
│   │   ├── cangjie-corpus/             # 仓颉内置语料搜索
│   │   ├── cangjie-lsp/                # 仓颉 LSP 客户端（CangjieLspClient）
│   │   ├── checkpoints/                # 检查点服务（RepoPerTaskCheckpointService）
│   │   ├── cloud-agent/                # Cloud Agent REST 客户端与工具桥接
│   │   ├── code-index/                 # 代码索引（Manager → Orchestrator → Embedder → Qdrant）
│   │   ├── command/                    # 斜杠命令服务
│   │   ├── glob/                       # Glob 模式匹配
│   │   ├── inline-completion/          # 行内代码补全
│   │   ├── latex/                      # LaTeX 编译服务
│   │   ├── matlab/                     # MATLAB/Octave 集成
│   │   ├── mcp/                        # McpHub（MCP 服务器管理中枢）
│   │   ├── mcp-server/                 # 内置 MCP Tools Server（HTTP）
│   │   ├── memory/                     # MemRL 跨任务记忆
│   │   ├── njust-ai-config/            # 配置目录工具
│   │   ├── rate-limiter/               # 请求令牌桶限流
│   │   ├── ripgrep/                    # ripgrep 搜索服务
│   │   ├── run-code/                   # 代码运行服务
│   │   ├── sandbox/                    # 命令执行后端（guarded-host / Docker）
│   │   ├── search/                     # 搜索服务
│   │   ├── skills/                     # SkillsManager（SKILL.md 发现与加载）
│   │   ├── telemetry/                  # 可选的离机错误上报客户端
│   │   ├── tree-sitter/                # Tree-sitter WASM 多语言解析（35+ 语言）
│   │   └── web-search/                 # Tavily 联网搜索
│   ├── shared/                         # 扩展内共享工具（modes、tools、cost、WebviewMessage 等）
│   ├── snippets/                       # 仓颉代码片段
│   ├── syntaxes/                       # 仓颉 TextMate 语法
│   └── utils/                          # 通用工具函数（路径、存储、token 计数、缓存度量等）
├── webview-ui/                         # React + Vite Webview 前端
│   └── src/
│       ├── components/                 # UI 组件
│       │   ├── chat/                   # 对话流、消息渲染、工具审批、检查点
│       │   ├── settings/               # Provider/MCP/索引/外观等设置
│       │   ├── modes/                  # 模式选择与自定义编辑
│       │   ├── history/                # 任务历史列表
│       │   ├── mcp/                    # MCP 服务器配置
│       │   └── common/                 # 通用 UI 原语
│       ├── context/                    # React Context 状态管理
│       └── i18n/                       # 前端国际化（en / zh-CN / zh-TW）
├── packages/                           # Monorepo 共享包
│   ├── types/                          # @njust-ai/types — 共享类型定义
│   │   └── src/
│   │       ├── mode.ts                 # Mode 系统（DEFAULT_MODES、ModeConfig、Zod Schema）
│   │       ├── api.ts                  # NJUST_AIAPI / NJUST_AIIpcServer 接口
│   │       ├── cloud.ts                # Cloud Agent 类型（deferred protocol、workspace_ops）
│   │       ├── mcp.ts                  # MCP 协议类型
│   │       ├── tool.ts                 # 工具组与权限类型
│   │       ├── message.ts              # 消息类型（ClineMessage、ClineSay、ClineAsk）
│   │       ├── model.ts                # 模型信息与提供商枚举
│   │       ├── providers/              # 各 Provider 专属类型（30+ 文件）
│   │       ├── skills.ts              # Skill 元数据类型
│   │       └── ...                     # 更多类型文件
│   ├── core/                           # @njust-ai/core — 平台无关核心逻辑
│   │   └── src/
│   │       ├── custom-tools/           # 自定义工具注册与序列化
│   │       ├── message-utils/          # 消息合并、指令序列合并、Token 统计
│   │       ├── task-history/           # 任务持久化历史管理
│   │       └── debug-log/              # 调试日志
│   ├── ipc/                            # @njust-ai/ipc — node-ipc 跨进程通信
│   ├── telemetry/                      # @njust-ai/telemetry — OpenTelemetry 集成（已简化）
│   ├── build/                          # @njust-ai/build — ESBuild 构建工具
│   ├── vscode-shim/                    # @njust-ai/vscode-shim — VS Code API 垫片
│   ├── evals/                          # @njust-ai/evals — 评估框架（Drizzle + PostgreSQL）
│   ├── prompt-engine/                  # 纯提示词渲染引擎
│   ├── mock-api-server/                # 测试用 Mock API 服务
│   ├── config-eslint/                  # 共享 ESLint 配置
│   └── config-typescript/              # 共享 TypeScript 配置
├── apps/                               # 应用程序
│   ├── cli/                            # @njust-ai/cli — 命令行工具（njust-ai 二进制）
│   ├── vscode-e2e/                     # VS Code 端到端测试
│   ├── vscode-nightly/                 # Nightly 发布打包
│   ├── web-evals/                      # Web 评估界面（Next.js）
│   └── web-njust-ai/                   # 公共网站（Next.js）
├── AGENTS.md                           # Cloud Agent 协议详细文档与开发约定
└── LICENSE
```
