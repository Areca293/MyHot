# 版本管理

首个正式版本用 v1.0.0，修复递增末位 v1.0.x，新功能用 v1.x.0，不兼容变更递增主版本。候选版可用 v1.1.0-rc.1。保护 main 和 v* 标签，禁止移位重用。只在主分支切换并合并发布工具后执行。

```bash
git switch main
git fetch origin --tags
git merge --ff-only origin/main
scripts/prepare-release.sh v1.0.0
```

脚本只比较本地已获取的 origin/main 和标签。确认该 SHA 的 Check 成功，核对 PR 分类、提交、配置和迁移摘要。若存在 site/changelog.json 也要核对，当前站点以 Release Notes 为准。人工确认后才执行打印的带注释标签和推送命令。首次发布会列出全部历史迁移，并不表示存量数据库需要重跑。

推送时 [Release 工作流](../.github/workflows/release.yml) 会校验版本和 main 祖先关系，按 [分类](../.github/release.yml) 生成说明。含预发布标识的版本标记为 prerelease。创建 Release 不会自动上线。部署时标签用于选取提交，脚本把 AIHOT_RELEASE 固定到完整 Git SHA，同时用于 /api/health 和 Sentry。用 `git rev-parse 'v1.0.0^{commit}'` 核对。
