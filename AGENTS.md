# AGENTS.md

This file provides guidance to agents when working with code in this repository.

- Settings View Pattern: When working on `SettingsView`, inputs must bind to the local `cachedState`, NOT the live `useExtensionState()`. The `cachedState` acts as a buffer for user edits, isolating them from the `ContextProxy` source-of-truth until the user explicitly clicks "Save". Wiring inputs directly to the live state causes race conditions.

- Cloud Agent local mock: Run `node src/test-cloud-agent-mock.mjs` from the repo root, set `njust-ai.cloudAgent.serverUrl` to `http://127.0.0.1:4000`, and use Cloud Agent mode in the extension. The mock exposes REST `GET /health`, `POST /v1/run`, `POST /v1/run/deferred/start|resume|abort`, `POST /v1/run/compile`, and optional MCP at `POST /mcp`. Optional mock API key env: `CLOUD_AGENT_MOCK_API_KEY`.

- Cloud Agent deferred execution protocol: When `njust-ai.cloudAgent.deferredProtocol` is `true` (**default**), the extension uses `POST /v1/run/deferred/start` and `POST /v1/run/deferred/resume` instead of single-shot `/v1/run`. The server returns `status: "pending"` with `pending_tools` (MCP-style `{ call_id, tool, arguments }`) and optional `workspace_ops`. The extension executes tool calls locally (read_file, write_file, apply_diff, list_files, search_files, execute_command), collects results as `{ call_id, content, is_error }`, and POSTs them back via `/v1/run/deferred/resume`. This loops until `status == "done"`, 50 iterations, or 120 seconds of total time, not counting time spent waiting for the user's approval (see `deferredConstants.ts`). `write_file`, `apply_diff` and `execute_command` always ask for approval; `read_file`, `list_files` and `search_files` also ask while `njust-ai.cloudAgent.confirmDeferredReadTools` is `true` (**default**). Credential/secret files (`.env`, private keys, etc., see `sensitivePath.ts`) are refused regardless of that setting. Set `deferredProtocol` to `false` to fall back to legacy `/v1/run`. Session cleanup: `POST /v1/run/deferred/abort` (`{ session_id, run_id? }`, idempotent 200) notifies the server when a deferred run ends or errors; older servers without this route return 404 and are ignored.

- Cloud Agent compile feedback loop: After workspace_ops are applied, the extension optionally calls `POST /v1/run/compile` (`{ session_id, workspace_path? }`) to compile on the server. If compilation fails, the extension sends compile errors back to `POST /v1/run` for the agent to fix, then re-compiles. This loops until compilation passes or `cloudAgent.compileLoop.maxRetries` (default 3) is reached. Controlled by `njust-ai.cloudAgent.compileLoop.enabled` (default **true**). Server must expose `POST /v1/run/compile` returning `{ success: boolean, output: string }`.

- Cloud Agent `POST /v1/run` optional `workspace_ops`: The JSON body may include `workspace_ops: { version?: 1, operations: [...] }`. Each operation is a discriminated object: `{ "op": "write_file", "path": "<relative>", "content": "<utf-8>" }` or `{ "op": "apply_diff", "path": "<relative>", "diff": "<SEARCH/REPLACE diff>" }` (same format as the built-in MCP `apply_diff` tool). Limits: at most 50 operations; path max 4096 chars; `content`/`diff` max 1,000,000 chars each. The extension applies these when `njust-ai.cloudAgent.applyRemoteWorkspaceOps` is `true` (**default**; set `false` to ignore); paths are constrained to the current workspace. Invalid `workspace_ops` is logged and ignored (the rest of the response still applies). When `njust-ai.cloudAgent.confirmRemoteWorkspaceOps` is `true` (default), each operation is shown in the chat as a normal tool approval (approve/reject) before it runs; set it to `false` to replace the per-step prompts with a single approval that lists every affected path (the batch still never applies without a click).

- Cangjie LSP smoke (needs local SDK): Extension Host with `CANGJIE_HOME` or `njust-ai.cangjieLsp.serverPath` set; open Output channel **Cangjie Language Server** and confirm no startup errors; status bar **仓颉 LSP** idle then running after first `.cj` open (or immediate if `.cj` already open). With no `.cj` open at activate, confirm log line deferring startup, then open a `.cj` and confirm server starts. Run **Cangjie: Restart Language Server** and confirm recovery. Multi-root: LSP `workspaceFolder` / `cjpm` root is the **first** workspace folder that contains `cjpm.toml`—verify diagnostics match that project when using multiple roots. If the LSP binary is missing or `client.start` fails, cjfmt/cjlint/compile-guard should still activate after that attempt (one-shot `onCangjieActivated`).

- Cangjie LSP vs local providers: The extension registers both the language client (completion, hover, diagnostics, etc.) and file-based providers (`CangjieSymbolIndex` fallbacks for definition/reference/rename/symbols). VS Code merges results where applicable; duplicates or ordering differences are possible—validate go-to-definition and outline on a real project if behavior looks odd.

- Cangjie toolset smoke (local SDK): With **empty** `njust-ai.cangjieTools.*` paths and unset `cangjieLsp.cjcPath`, verify save-time `cjfmt`, `cjlint` diagnostics, `cjpm` tasks/commands, Run Code on `.cj` (project with `cjpm.toml` and single-file), **Cangjie: Profile** (`cjprof`), and status bar SDK version (via `cjc --version`). Then set **wrong** explicit paths and confirm failures are visible (no silent fallback—`resolveCangjieToolPath` returns undefined when a configured file is missing). Set only `njust-ai.cangjieLsp.cjcPath`; macro expand, status bar version, and Run Code should all use that compiler.

- Cangjie `CANGJIE_HOME` vs `cangjieLsp.serverPath`: `CangjieLspClient` can infer SDK home from `serverPath`; `cangjieToolUtils.detectCangjieHome()` does **not** read `serverPath`—only `CANGJIE_HOME`, well-known install dirs, then tools fall back to PATH. If you rely solely on `serverPath` without `CANGJIE_HOME`, the LSP may start while CLI tools (`cjfmt`, `cjpm`, etc.) still fail unless their executables are on PATH or you set per-tool paths.

- vitest `vi.mock` path trap: When the test file sits in a `__tests__/` subdirectory (e.g. `src/core/task/__tests__/`), `vi.mock` paths MUST be calculated from THAT directory, NOT from the adjacent source directory. Vite import resolution may walk up parent directories when a path doesn't resolve, but `vi.mock` does NOT share this fallback. Example: from `src/core/task/__tests__/`, `../errors/apiErrorClassifier` resolves to `src/core/task/errors/` (wrong, doesn't exist), but the correct path is `../../errors/apiErrorClassifier` (→ `src/core/errors/`). Always verify module paths resolve to the same absolute file as the source file's import.

## Cloud Agent MCP 协议

- **协议选择**：`AdapterFactory` 根据 `profile.protocolType` 创建适配器。`"mcp"` → `McpProtocolAdapter`（`@modelcontextprotocol/sdk` 的 `StreamableHTTPClientTransport`）；`"rest"`（或未知值）→ `RestProtocolAdapter`。未知类型会 fallback 到 REST 并在日志中打 `warning`。

- **强制 Legacy 模式**：MCP **不走 deferred 协议**。`CloudAgentOrchestrator.runOnce()`（由 `run()` 调用）仅在 `deferredProtocol` 开启且 `profile.protocolType !== "mcp"` 时才进入 `runDeferredLoop`。原因是 MCP 的 `submit_task` 工具在**服务端内聚**了 deferred 逻辑（start/resume 循环在服务器内部完成），客户端只需一次性调用并等待最终响应。

- **Callback Handler**：`McpProtocolAdapter` 在 `connect()` 后自动注册 3 类 notification handler：

    - `notifications/cloudagent/text` → `onText`
    - `notifications/cloudagent/reasoning` → `onReasoning`
    - `notifications/cloudagent/done` → `onDone`

    `CloudAgentClient` 在构造函数中通过 `setCallbackHandler()` 注入。所有 handler 均包裹 try-catch，错误只打 `warn` 不抛异常。

    `cloudagent/executeTool` 请求 handler 与 `onToolExecute` 已因安全原因移除：它允许远程服务器在没有白名单的情况下触发本地工具。MCP 模式因此不支持服务端到本地的工具桥接；恢复前必须先设计严格的工具白名单。

- **连接生命周期**：同步 `initialize()` → 异步 `connect()`（MCP 握手）→ `callTool()` → `disconnect()`。`connect()` 集成 `AbortSignal` timeout（`Promise.race`）。`CloudAgentClient.withMcpAdapter()` 包装调用：异常时自动 `disconnect()`，成功路径的释放由 `CloudAgentOrchestrator.runLegacy()` 的 `finally` 块负责。

- **认证**：`buildMcpAuthHeaders()` 在 `initialize()` 时将认证头注入 transport 的 `requestInit.headers`。支持 `bearer` / `api-key` / `custom` 三种 `auth.type`。空 token 时打 `warning`（不抛异常）。

- **Compile 反馈闭环**：MCP 模式下 `compile` 同样通过 `callTool(MCP_TOOLS.COMPILE)` 调用。`parseCompileResponse()` 默认 `success: false`（安全失败，不静默吞错）。其余 compile 反馈循环逻辑与 REST 相同。

## 日志系统使用规范

本仓库有两个日志系统，使用场景不同：

### System A: `logger` (`@njust-ai/core/shared`)

**默认选择。** 用于所有业务代码、service、工具、任务执行路径。

**四个级别：** `logger.error(scope, msg, err)` / `logger.warn` / `logger.info` / `logger.debug`。Scope 参数固定为模块名称。

**规则：**

- 不要静默吞错——每个 `catch` 至少调用 `logger.debug`
- 不要用 `console.*` 代替（ESLint `no-console` 会拦截）

### System B: `CompactLogger` (`src/utils/logging/CompactLogger.ts`)

**专用系统。** 用于日志压缩存储到磁盘文件，不用于日常业务日志。仅在激活性能分析、LSP 诊断等特定场景使用。

**不要用于：** 一般 catch 日志（用 System A）、错误遥测（用 `TelemetryService`）、用户可见消息（用 `task.say()`）。

### 选择速查

| 场景             | 用哪个                              |
| ---------------- | ----------------------------------- |
| catch 块记录错误 | `logger.debug("Scope", "ctx", err)` |
| 非致命恢复       | `logger.warn("Scope", "msg", err)`  |
| 致命错误         | `logger.error("Scope", "msg", err)` |
| 写入文件离线诊断 | `CompactLogger`                     |
| 错误遥测         | `TelemetryService.reportError()`    |

## 通用约束

- **删除文件前必须用户确认**：Agent 在执行任何 `git rm`、手动删除文件、或通过代码逻辑删除用户工作区文件的操作前，**必须先向用户展示待删除文件列表并获得明确确认**（如用户回复 "确认删除" 或选择 "是"）。禁止在未经用户许可的情况下静默删除任何文件。此约束适用于代码提交、重构、清理等所有场景。
- **提交代码前必须用户确认**：Agent 在执行 `git commit` 或等效提交操作前，**必须先向用户展示本次提交的变更摘要（受影响的文件列表和关键修改点）并获得明确确认**。禁止在未经用户许可的情况下静默提交任何代码。
- Test Naming Convention: All new test files MUST use `.test.ts` / `.test.tsx` suffix (not `.spec.ts`). Existing `.spec.ts` files are grandfathered. See `docs/compose/task-lists/test-naming-convention.md` for details.
