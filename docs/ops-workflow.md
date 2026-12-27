# Issue 与维护流程

维护者先执行 `scripts/sync-github-labels.sh --dry-run` 核对，再用 `gh auth login` 和 `scripts/sync-github-labels.sh --repo Areca293/MyHot` 创建或更新标签。不会删除其他标签。

1. 发现故障先记录时区、影响与版本。一般反馈可走 [网站](https://myhot.xyz/zh/feedback)，安全漏洞按 SECURITY.md 私报。Issue、PR 和截图均要脱敏。
2. 选故障、问题或建议模板。维护者移除 triage，保留一个优先级。全站中断或数据风险用 P0-critical，立即止损。核心功能受损用 P1-high，尽快修。一般缺陷用 P2-medium 排入近期版本。小改进用 P3-low 集中做。受阻时加 blocked，写明依赖。
3. 从最新 main 切短分支。复现后做原子提交，在独立测试库上跑 `npm run ci:local`。PR 写 Fixes #编号 或 Refs #编号，说明迁移、环境变量、验证和回滚，按需加 migration、breaking。
4. Settings → Rules → Rulesets 为 main 要求 PR 和必需状态检查 `check`。CI 通过后由维护者合并并发布。验收线上版本和原故障，回填结论再关闭 Issue，未解决则重开。不处理时说明原因并加 wontfix。
