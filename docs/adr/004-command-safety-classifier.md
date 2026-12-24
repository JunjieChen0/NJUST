# ADR-004: 多层命令安全分类器链

## Status

Accepted

## Context

AI Agent 模式下，LLM 会生成 shell 命令供执行。需要防止危险命令（`rm -rf /`、fork bomb、数据擦除等）被直接执行，同时不过度限制正常的开发操作。

挑战在于：

- 命令形式多样（bash、PowerShell、多段管道、引号嵌套）
- 误报会中断用户工作流
- 绕过（bypass）模式仍需要保留底线防护
- 新的攻击向量不断出现

## Decision

实现 4 层纵深防御链：

```
Layer 1: BashCommandAnalyzer (静态模式匹配)
    ↓ pass
Layer 2: commandSafety (语义分析)
    ↓ pass
Layer 3: Auto-approval 最长前缀匹配 (白名单)
    ↓ pass
Layer 4: NetworkGuard (网络命令限制)
    ↓ pass
→ 允许执行
```

**关键设计：**

- 每层独立评估，任一层返回 `forbidden` 则阻止
- `forbidden` 级别命令即使在 bypass 模式下也被阻止（硬编码安全底线）
- `dangerous` 级别命令需要用户手动确认
- 分类结果带有 reason 字段，用于向用户解释为何被阻止

**分层职责：**

- Layer 1：正则匹配已知危险模式（`rm -rf`、`mkfs`、`:(){:|:&};:`）
- Layer 2：语义理解命令意图（文件删除、权限修改、网络外传）
- Layer 3：基于 auto-approval 配置的最长前缀匹配白名单
- Layer 4：限制出站网络命令（`curl`、`wget` 到非本地地址）

## 更新（2026-12-21）

当前实现与上面的四层示意有以下差异：

- `commandSafety.ts` 调用 `BashCommandAnalyzer`，并补充 SQL 和环境变量修改等规则；两者不是先后独立的两层。
- `networkGuard` 用于扩展自身发出的 HTTP 请求（网页抓取、搜索、Cloud Agent、错误上报），不检查终端里的 `curl` / `wget`。
- 执行前由 `src/services/sandbox/commandSecurity.ts` 的 `assertCommandSecurity` 统一检查：命令替换对所有来源一律拒绝；MCP 和 Cloud Agent 来源还禁止命令串联与重定向。
- bypass 模式下，`forbidden` 命令和显式 `deny` 规则仍然生效，显式 `ask` 规则仍会询问。权限分类器需要用 `njust-ai.permissionClassifierEnabled` 手动开启（默认关闭），开启后在 bypass 下同样生效。
- 删除文件、`git commit`、强制推送、`git reset --hard` 等命令在 bypass 下仍需确认；如果同时是无人值守，则直接拒绝。CLI 非交互模式使用 `*` 白名单，不受此限制。规则只有一份：`packages/core/src/auto-approval/commandPolicy.ts`。它用来防误操作，不是安全边界：脚本和解释器仍可绕过，运行不可信任务时应使用 Docker 沙箱。
- 权限状态刷新失败或规则配置非法时，按“全部询问”处理。

排查误报时以[命令拦截排障](../runbooks/003-command-interception-false-positive.md)中的实现位置为准。

## Consequences

**正向：**

- 纵深防御：单层故障不会导致完全绕过
- 用户可见性：每次阻止都带有明确的 reason 和建议
- 可配置性：auto-approval 规则允许用户逐步扩展信任范围
- bypass 模式下的 hardline 防护防止灾难性操作

**负向：**

- 规则维护成本高，需要持续跟踪新的攻击向量
- 复杂的 shell 语法（子 shell、here-doc、process substitution）可能漏检
- 多段命令（`&&`、`||`、`;`、`|`）需要分别分析每段
- Windows 命令（PowerShell、cmd.exe）需要额外的分类器
