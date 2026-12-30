# 在受信工作树交付 Git 变更

[文档导航](README.md)

使用 NaviPlane 根目录的 `pnpm git:delivery` 审阅差异，分别确认本地提交、推送功能分支和创建 GitHub 草稿 PR。Git 原生命令负责暂存区、工作树、提交和非强制推送。GitHub CLI 负责读取远端分支、校验 SHA 和创建 PR。无需给 Agent Server 添加发布凭据或引入新的运行服务。

## 操作边界

- 只在自己管理、信任 Git 配置与钩子的电脑上运行，选择已检出的工作树根目录。暂停并发写入。云沙箱生成的文件先审阅，再带入受信的本地克隆。不要直接在不可信沙箱里登录 GitHub，也不要把沙箱生成的 Git 配置、钩子或凭据复制到本机。
- 需要 Git 和 Node.js。推送和建 PR 还需要本机已登录的 `gh` 及 Git 远端写权限。仅支持 github.com 同仓库功能分支，`origin` 必须使用单一 HTTPS 或 `git@github.com:OWNER/REPO.git` 地址，读写地址相同。拒绝在 URL 中嵌入令牌。
- 选择与基准分支不同的功能分支。若工作树包含 `refs/navi/base`，将该提交作为固定基准。其余工作树使用本地的 `refs/remotes/origin/<base>`，请事先按需获取更新。基准必须为 HEAD 的祖先。远端基准变更时停止发布，核对版本后重新审阅。
- 交付记录包括基准后的整个分支历史。审阅输出含提交列表、相对基准的净 Diff 和暂存变化，可能含敏感内容。请在私有终端核对所有提交、二进制文件和未跟踪文件，必要时逐个查看历史补丁。常见密钥路径检查只提供辅助防护，无法发现所有秘密。命令参数、标题与正文也不要包含凭据。

## 从审阅到草稿 PR

以下命令均在 NaviPlane 项目根目录执行。示例中的路径、分支、提交信息和审阅编号请替换为实际值。每次只执行当前已获授权的一步。

```sh
ROOT=/path/to/trusted/feature-worktree
git -C "$ROOT" add -- src/report.ts
pnpm git:delivery review --root "$ROOT" --base main
```

仅暂存的文件进入新提交。确认 Diff 后，复制末行的 Review ID。编号绑定工作树路径、远端、分支、基准、HEAD 和暂存树。它用于检测变化，不能代替身份认证或访问授权。

```sh
pnpm git:delivery commit --root "$ROOT" --base main --approve REVIEW_ID --title "feat: generate report"
```

提交后原编号失效。检查项目测试和构建，在满足[交付验证](verification.md)条件时可运行 `pnpm exec tsx scripts/verify-delivery.ts --root "$ROOT" --trusted` 并核对报告中的 SHA。再审阅即将推送的内容。

```sh
pnpm git:delivery review --root "$ROOT" --base main
```

确认新编号与目标分支后，单独授权推送。推送限定为已审阅的提交和当前功能分支，不强推，不附带标签。命令完成后复核远端 SHA。

```sh
pnpm git:delivery push --root "$ROOT" --base main --approve NEW_REVIEW_ID
```

确认要公开给仓库成员的标题和说明后，单独创建草稿 PR。不会自动合并。远端分支仍可能在检查与写入之间发生变化，合并前须核对 GitHub 页面上的实际版本与 CI。

```sh
pnpm git:delivery pr --root "$ROOT" --base main --approve NEW_REVIEW_ID --title "Generate report" --body "See test results in CI."
```

中断或收到未确认提示时，先通过 `git status`、`git log -1`、`git ls-remote` 和 GitHub PR 列表核对，避免重复提交或发布。脚本不会自动重试。

## 回归边界

`pnpm exec vitest run tests/unit/git-delivery.test.ts` 使用临时 Git 工作树和本地裸仓库，替换 Git 推送目的地与 GitHub API。覆盖暂存区变更、保留未暂存内容、旧编号拒绝、基准漂移、敏感路径、PR 前置检查与草稿请求。真实 GitHub 权限、网络断开和分支保护需另验。
