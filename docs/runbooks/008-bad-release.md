# Runbook 008: 发布后发现严重问题

插件市场的最新版本不能直接“退回”旧版。恢复的办法是**发布一个版本号更高、内容正确的新版本**；在它上架前，让受影响的用户先手动装回旧版。

## 1. 判断是否需要处理

符合任一条就立即处理，否则随下一次正常发布修复：

- 扩展无法激活，或主要模型无法使用
- 丢失或损坏用户的文件、任务记录、设置
- 泄露凭据，或绕过审批执行操作

涉及安全的问题先按 [SECURITY.md](../../SECURITY.md) 处理，修复版上架前不要在公开的 issue 或 PR 里写利用细节。

## 2. 让用户先装回旧版

用户可以在扩展页面的齿轮菜单中选择 **安装特定版本**（Install Specific Version），并关闭该扩展的自动更新。也可以从 [Releases](https://github.com/JunjieChen0/NJUST/releases) 下载旧版安装包，先核对校验和再安装：

```bash
sha256sum --check njust-ai-<旧版本>.vsix.sha256
code --install-extension njust-ai-<旧版本>.vsix --force
```

校验文件里的路径以 `bin/` 开头，请把安装包放进 `bin/` 目录后再核对。

2026.12.4 之后的版本还可以核对安装包确实由本仓库的发布流程构建：

```bash
gh attestation verify njust-ai-<旧版本>.vsix --repo JunjieChen0/NJUST
```

安装旧版前确认它能读取新版写入的数据。如果问题版本改过设置或任务记录的格式，先备份扩展的数据目录。

## 3. 发布修复版本

1. 从最新的 `main` 建分支。能确定是哪次改动造成的，就用 `git revert`；否则做最小修复。
2. 补一条能重现问题的测试，并添加 `.changeset/*.md` 说明。
3. 合并后，机器人会更新 `changeset-release/main` 分支。核对其中的版本号和更新日志，手动建版本 PR，检查全过后合并。
4. 合并会触发 `marketplace-publish.yml`。它只发布还没有标签的版本，因此**不要删除或移动旧标签来重发同一版本**。
5. 在 GitHub Actions 中批准 `production` 环境。

如果上传时插件市场返回 503，在同一次运行中重跑失败的任务，并再次批准。

## 4. 核对

- 标签和 GitHub Release 对应 `main` 上的预期提交
- 安装包的 SHA-256 与 Release 一致
- 插件市场显示新版本（通常需要十几分钟）
- 在干净的 VS Code Profile 中安装新版，确认原来的问题已消失

## 5. 收尾

- 在问题版本的 Release 说明里注明问题和应升级到的版本
- 记录起因、影响的版本、为什么发布前没有发现，并补上相应的自动检查

CLI 单独发布，流程见 `.github/workflows/cli-release.yml`；用户可以安装指定的旧版本。
