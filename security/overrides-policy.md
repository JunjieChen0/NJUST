# pnpm overrides 治理策略

`package.json` 的 `pnpm.overrides` 用强制版本覆盖整棵依赖树。它是安全补丁的主要手段，但也最容易失去可追溯性：一条 override 会影响所有传递依赖，且在无人察觉的情况下掩盖上游新公告。

## 现状与分类

当前共 103 条 override，按用途分三类：

1. **安全修复**：为已知公告强制最低安全版本（如 `tar-fs`、`undici`、`dompurify`、`lodash`、`js-yaml`、`form-data`、`ws`、`axios`）。这类必须保留，并应附公告编号。
2. **兼容性/行为修复**：上游版本与工作区其他依赖冲突时的钉死（如 `@types/react`、`esbuild`、`vite`）。上游修复发布后应移除。
3. **浮动范围**（16 条，形如 `>=x.y.z`）：用于让传递依赖跟随较新版本，主要出现在 `minimatch` / `brace-expansion` 一线。浮动范围的代价是无法复现历史构建。

### 2026-12-22 变更

总数不变（移除 2 条，新增 2 条），新增条目复核日为 2027-12-22：

| 条目                         | 变更 | 原因                                                                           |
| ---------------------------- | ---- | ------------------------------------------------------------------------------ |
| `parse5` `^8.1.1`            | 新增 | GHSA-wp8c-jm64-5g84；`cheerio` 最新版 1.2.0 仍依赖 `parse5 ^7`，上游升级后移除 |
| `exceljs>unzipper` `^0.12.5` | 新增 | GHSA-2756-j7rr-9464；`exceljs` 最新版 4.4.0 仍依赖 `unzipper ^0.10`            |
| `tar`                        | 移除 | 修复版 `tar` 8 要求 Node 22；升级 Tailwind 4.3.5 后依赖树不再包含 `tar`        |
| `@isaacs/brace-expansion`    | 移除 | 依赖树中已不存在                                                               |

同时提高下限：`cross-spawn` `^7.1.1`（GHSA-ghv9-86vm-4v8m、GHSA-m6qr-m48x-3xhh、GHSA-w3gc-668g-rf8f）、`vite` `^6.4.6`（GHSA-p4f5-76q4-ffq7）、`next` `^16.4.5`（GHSA-mfr8-8qww-v76h 等 7 条中危）、`ws` `^8.23.0`（GHSA-37g9-w4hg-h9qr）、`dompurify` `^3.5.0`（GHSA-hrxw-jjj6-2g2j）、`@vscode/vsce>minimatch` `^11.0.8`（GHSA-cf2h-pxjq-68xw）。

### 2026-12-23 变更

总数不变。`axios` 由 `1.20.0` 提高到 `1.21.1`（GHSA-6746-99mh-37fc，1.21.0 起修复），复核日为 2027-12-23。`es-toolkit`（GHSA-mc5p-3gj7-h877）在 `ink`、`mermaid` 声明的范围内已有修复版，只刷新了锁文件，不需要 override。

### 2026-12-24 变更

新增 1 条，属于兼容性修复，复核日为 2027-12-24：

| 条目                  | 变更 | 原因                                                                                                                                                                                                             |
| --------------------- | ---- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `openai>zod` `^4.6.6` | 新增 | `openai` 5.x 只声明支持 zod 3，工作区使用 zod 4。原来的 `peerDependencyRules` 在 pnpm 10.8.1 的严格模式下只隐藏提示、仍会失败，使重新生成锁文件和 Dependabot 更新都报错。升级到声明支持 zod 4 的 `openai` 后移除 |

### 2026-12-25 变更

总数不变。`axios` 由 `1.21.1` 提高到 `1.22.0`，跟随直接依赖的版本，不涉及新公告，复核日为 2027-12-25。

同日处理 Dependabot 中低危告警，总数加 1，复核日为 2027-12-25：

| 条目                                                                                                       | 变更           | 原因                                                                           |
| ---------------------------------------------------------------------------------------------------------- | -------------- | ------------------------------------------------------------------------------ |
| `hono` `^4.13.26`、`@hono/node-server` `~2.1.6`、`postcss-selector-parser` `^6.1.6`（GHSA-67xj-gfww-g738） | 提高下限       | 同一大版本内已有修复版。`@hono/node-server` 2.2 需要 Node 22，因此限制在 2.1.x |
| `eslint`、`eslint-plugin-react`、`vscode-languageclient`、`mocha`、`syncpack`、`glob` 的 `minimatch`       | 改为 `^11.0.8` | GHSA-c859-jr93-m5j4、GHSA-g3hv-75wg-m249；10.x 没有修复版                      |
| `typedoc>minimatch` `^11.0.8`                                                                              | 新增           | 同上                                                                           |
| `@ai-sdk/provider-utils@3.0.5` `~3.0.28`                                                                   | 新增           | GHSA-866g-f22w-33x8；`sambanova-ai-provider` 最新版 1.2.2 仍固定 3.0.5         |
| `minimatch@10.2.5>brace-expansion`                                                                         | 移除           | 依赖树中已不存在                                                               |

`semver` 6.x（GHSA-rfgr-cjwv-66j6）只刷新了锁文件。

以下告警暂时无法修复：

- `domutils` 3.x 与 `css-what` 6.x（GHSA-qx47-vpjg-465w、GHSA-pvqx-4ghw-x6gp、GHSA-4x64-245j-54h4）：修复版只有新的大版本，`cheerio` 最新版 1.2.0 不支持。
- `katex` 0.16（GHSA-238p-pmpm-9mq7，低危）：`rehype-katex` 与 `mermaid` 只支持 0.16。

### 2026-12-26 变更

总数不变，也没有新增公告。`semver`（GHSA-rfgr-cjwv-66j6）在各依赖声明的范围内已有修复版，只刷新了锁文件：7.7.4 和 7.8.5 改为 7.8.6，5.7.2 改为 5.7.3。

`domutils` 3.x 的中危公告（GHSA-qx47-vpjg-465w、GHSA-f3vc-4w2g-4762）能被抓取的网页触发，已改写 `src/core/tools/helpers/htmlConversion.ts` 避开：只访问直接子节点，不在整页中查找或删除节点。

## 规则

- **新增 override 必须登记理由**。在 `security/audit-exceptions.json` 追加条目（`package` 或 `paths` + `reason` + `owner` + `expires`），或在本文件相应分类下说明。
- **安全类 override 应写明公告编号**（GHSA / CVE）。没有编号的按兼容性修复处理。
- **浮动范围应逐步替换为精确下限**。`>=` 允许意外的大版本跳跃，优先写成 `^x.y.z` 或确切版本。
- **每条 override 必须有到期复核日**，默认不超过 12 个月。

## 复核流程

每季度执行：

```sh
pnpm audit --json > audit.json
node scripts/vulnerability-report.js < audit.json
```

对每条 override 判断：上游是否已发布安全版本？若已发布，移除 override 并升级依赖；若仍需要，更新到期日并记录为什么仍不能移除。

## 已知例外

- `@lmstudio/sdk>zod`：SDK 仍固定 `zod ^3.22.4`，与工作区 zod 4 冲突。详见 `security/audit-exceptions.json` 中 `GHSA-mrhx-c7xc-m3w5`，到期 2027-03-31。
- `cheerio>domutils`：`cheerio` 最新版 1.2.0 仍依赖 `domutils ^3.2.2`，3.x 没有修复版，强制覆盖到 4.x 会使选择器报错，因此不加 override。详见 `security/audit-exceptions.json` 中 `GHSA-42h4-gpjh-8xhf` 与 `GHSA-67qx-9g9r-35qr`，到期 2027-03-31。
- 16 条 `>=` 浮动范围集中在 ESLint 与 `minimatch` 生态，属于"让传递依赖取较新补丁"的临时手段，非长期方案。
