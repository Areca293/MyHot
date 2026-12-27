# MyHOT 运维手册

故障时先记录时间、最后一次正常访问、受影响入口和当前版本，再保存相关日志。所有命令默认在目标机器的项目根目录执行。以下命令只用于诊断，日志原件仅留在受控机器。

```bash
date -u
git rev-parse HEAD
docker compose --profile https ps -a
curl -fsS http://127.0.0.1:3000/api/health
deploy/ops-snapshot.sh
docker compose --profile https logs --since 30m --tail 200 api media web worker setup db caddy
```

## 一、架构与入口

| 服务 | 数据与端口 | 首先检查 |
| --- | --- | --- |
| caddy | https 配置下对外 80/443，证书在 caddy 卷 | 域名解析、证书、[边界规则](../deploy/Caddyfile) |
| web | 3000，生产只映射回环。SSR 经 HTTP 访问 API | /healthz、/ 和 /zh |
| api | 内网 3001，公开读取、后台和 Worker 看门狗 | /api/healthz 存活，/api/readyz 就绪，/api/health 返回 db 和 release |
| media | 内网 3002，图片代理和分享图 | /api/img-proxy、/og/site.png |
| worker | 不开放 HTTP，负责采集、模型、归组、报告、备份和告警 | 后台 /admin/runs、心跳、job_runs、pgboss.job |
| db | PostgreSQL 17，内网 5432，db 卷 | 空间、连接、慢查询、schema_migrations |
| setup | 无端口，依次迁移与导入信源，正常退出码为 0 | 部署日志。与后端共享 data 卷的 /data |

[Compose](../docker-compose.yml) 中 data 存上传文件、反馈截图、缓存与本地备份。Web 不挂载它。不要公网映射数据库、API、媒体、Hub 或内部指标。外部可用性和邮件在管理电脑关机后仍应独立运行。开通前核对平台免费额度和超额计费，逐项验证实际收件。

| 能力 | 操作入口 | 验收 |
| --- | --- | --- |
| GitHub main、Actions | [分级](ops-workflow.md)、[版本](release-process.md)、[审批](cicd.md) | main 有保护，Check 成功，production 审批 |
| Cloudflare R2 | [备份与演练](backup-drill.md) | 每日 04:10，最近 26 小时有成功上传 |
| Better Stack 或 UptimeRobot | [六项探活](../deploy/monitoring/uptime/README.md) | 站外故障与恢复邮件 |
| Alert Bridge | [配置](../deploy/monitoring/alert-bridge/README.md)、[告警覆盖](worker-alerts.md) | Resend 或 Brevo 收件，可选 WhatsApp 已批准模板 |
| Netdata Cloud | [主机监控](../deploy/monitoring/netdata/README.md) | 主机和容器图表，阈值与恢复邮件 |
| Sentry | [后端错误追踪](deploy.md#后端错误追踪) | 版本、环境、签名与问题邮件 |

## 二、巡检节奏

- **每天**核对外部六项、证书余期、Sentry 新问题、09:00 汇总、当日内容和报告、备份对象及磁盘余量。看 /admin/runs 是否有连续失败。以下命令中 SITE_URL 为已核实的公网根地址，第一条从站外运行。
- **每周**比较 Netdata 的 CPU、可用内存、Swap、磁盘增长和容器重启。查队列最早等待、付费回执、服务商余额和发送失败。核对未关闭的 P0/P1，记录排查人和时间。
- **每月**从桶下载同一时间戳的一组可信备份，在独立测试机演练。记录恢复耗时、数据截止点、附件数和清理结果。核对生命周期、账单与免费额度，复测邮件和审批，撤销闲置密钥。

```bash
node scripts/check-public-endpoints.ts --base "$SITE_URL" --json
docker compose exec -T worker node scripts/check-backup-config.ts --check-db
docker compose exec -T db psql -X -U aihot -d aihot -v ON_ERROR_STOP=1 <<'SQL'
SELECT key, updated_at FROM settings WHERE key IN ('heartbeat.worker','watchdog.worker','backup.last');
SELECT job, status, started_at, finished_at FROM job_runs
 WHERE job IN ('ops.backup','reports.compose','sources.schedule','content.sweep','ops.alerts')
 ORDER BY started_at DESC LIMIT 30;
SELECT name, state, count(*), min(start_after) FROM pgboss.job
 WHERE state IN ('created','retry','active') GROUP BY name,state ORDER BY min(start_after);
SELECT kind, max(key) FROM reports GROUP BY kind;
SQL
# 以下在隔离演练机执行，只有 dump 时省略 --files
deploy/verify-backup-restore.sh --dump "$DUMP" --files "$FILES"
```

## 三、故障排查矩阵

| 现象 | 证据与判断 | 处置和复验 |
| --- | --- | --- |
| 域名不可达或 HTTPS 异常 | 站外运行 `curl -Iv "$SITE_URL/"`，对照本机 /healthz。检查 DNS 的 A、AAAA、证书链和 caddy 日志 | 修复错误记录、防火墙或 SITE_DOMAIN，确认 80/443 可达和续期成功，复测中英文首页 |
| 502 或 503 | 区分 Web、API 和 Media 路由。检查 setup 退出码、服务健康、db 连接及 readyz 的 listening | 修复上游或数据库通知通道后仅重建受影响服务，确认 readyz 和原请求均成功 |
| 首屏慢、延迟上升 | 运行 [快照](../deploy/ops-snapshot.sh)。Web /internal/metrics 和 API /api/internal/metrics 只在容器回环读取。hit_ratio 是新鲜缓存命中率，pg_checkout_ms 高提示取连接慢，loop_p95_ms 高提示事件循环繁忙 | 按发布时点比对负载、慢 SQL、缓存失效和进程数。先确认瓶颈，再调整资源。用 smoke 对照 /terms p95 |
| 新闻停止更新 | 看 COLLECT_ENABLED、Worker 心跳、sources.schedule、sources.fetch 的 start_after、信源失败比例、EGRESS_PROXY_URL | 恢复已授权的采集配置、出口或消费进程，核对最新 articles.discovered_at。不要批量清队列 |
| 翻译或模型卡住 | 核对 MODEL_CALLS_ENABLED、路由启用状态、免费额度、付费预算、熔断及 /admin/runs 的回执 | 恢复可用模型或等额度重置。未知结果先对账，禁止绕过回执、直接重发或自行切付费 |
| 图片失败 | 分别检查分享图和文章代理，查 media 健康、上游限流、流量预算及签名配置 | 修复上游或配置，必要时只重建 media。验证原始页面和分享图 |
| 日报、周报或月报缺期 | 查 reports.compose 每半小时的执行、reports 最新 key、[刊期](../site/site.ts) 及可发布素材 | 先修复每日素材、归组和模型，再等下一轮补作，核对三类归档 |
| 后台无法登录 | 看 TRUST_PROXY、代理覆盖的 X-Forwarded-Proto、HTTPS Cookie、密码和 SESSION_SECRET 是否一致 | 修正可信代理边界。改密后重建全部 API 实例加载配置，确认旧会话失效，新会话可登录 |

证据留存后，仅当确认进程异常才使用 `docker compose restart media` 等针对性重启。环境变量变化需 `docker compose up -d --no-deps --force-recreate api` 等重建操作。Worker 需保留 515 秒优雅停止时间，不强杀。

## 四、发布、回滚与灾难恢复

**常规发布。** 在独立测试库完成 `npm run ci:local`，大改动先做 [预发布验收](../deploy/staging/README.md)。按 [版本流程](release-process.md) 更新并检查 main，执行 `scripts/prepare-release.sh v1.0.0`（替换为拟发版本），人工打标签并推送。核对 Release Notes，选择 [Deploy 工作流](../.github/workflows/deploy.yml) 审批或上机操作。不要两路同时发版。

```bash
git fetch origin --tags
deploy/release.sh --ref "$TAG" --dry-run
deploy/release.sh --ref "$TAG"
node scripts/check-public-endpoints.ts --base "$SITE_URL"
```

**回滚。** 核对 .data/releases/history.log、线上 release、迁移记录与备份。先 `deploy/rollback.sh --to "$GOOD_SHA" --dry-run`。无数据库差异时去掉预演参数执行。若库领先，仅经审核确认完全兼容才可加 --allow-schema-ahead。删列、删表、类型不兼容或无法确认时先停写并保存现场，评估丢失的写入，优先向前修复。需要恢复时用对应时点的库和附件在空环境重建，验收后切流。不要删除生产卷，不混用新旧写入程序。setup 失败后不得绕过迁移直接启动应用。

**新机器恢复。** 先隔离旧主机写入，选定恢复点和已知匹配的代码 SHA。保留现有卷与故障证据。下列步骤只适用于全新机器、空卷和已验证的可信归档。

1. 安装 Docker Compose，检出可信版本。从私有保管库重建 .env 和模型、采集、鉴权配置，按 [部署文档](deploy.md) 核对 SITE_URL、SITE_DOMAIN、PORT 和 TRUST_PROXY。保持采集、模型和索引开关关闭，先留空 Hub、备份桶和 Sentry。恢复必要的签名密钥，轮换疑似泄露的凭据。
2. 从 R2 取同一时间戳的 .dump 和可选 -files- 压缩包，核对 SHA-256。DUMP、FILES 指向本地可信文件，无附件时不设 FILES。在隔离机按 [演练流程](backup-drill.md) 先验证。检查新主机有充足空间，确认无同名旧项目。

```bash
git checkout --detach "$GOOD_SHA"
export AIHOT_RELEASE=$(git rev-parse HEAD)
docker compose build
docker compose up -d --wait db
docker compose exec -T db pg_restore -U aihot --no-acl --no-owner --exit-on-error -d aihot < "$DUMP"
if [ -n "${FILES:-}" ]; then
  gzip -t "$FILES" && docker compose run --rm --no-deps -T setup tar -xzf - -C /data < "$FILES"
fi
docker compose run --rm setup
docker compose up -d --wait --no-deps api media web
node scripts/smoke.ts --base http://127.0.0.1:3000
```

3. 每步检查退出码，任一步失败即停止。检查行数、最近文章和刊物、附件权限、管理员登录以及历史会话是否需要撤销。检查备份中的待执行任务、通知和未结算回执，避免重复扣费和重复通知。对照备份时间列出不可恢复区间。
4. 保证只有一台机器写入。评审通过后恢复必要配置，重新创建关联容器，在 DNS 切换后执行 `docker compose --profile https up -d`。验证证书、六个端点、实际版本、Worker 心跳、邮件与下一次备份。记录实际恢复时间、数据损失及复盘链接。

## 五、事故处理

1. **Detect** 记录发现时间、告警来源、版本与最后正常时间。
2. **Triage** 用 [故障模板](../.github/ISSUE_TEMPLATE/ops_incident.yml) 定 P0/P1，明确负责人和影响。
3. **Mitigate** 先保留现场，选择最小止损动作并记录审批。
4. **Investigate** 关联发布、资源、日志签名、回执和后台任务，区分已证实原因与假设。
5. **Resolve** 验证原故障、读写一致性和恢复邮件，观察一个相关调度周期。
6. **Postmortem** 使用 [复盘模板](postmortem-template.md) 跟进改进项、验证方式和期限。

## 六、只读诊断与私人资产

未来可将脱敏的 WEBHOOK_HUB_URL 事件副本、Sentry 只读项目、/api/health 及过滤后的日志交给诊断助手，按时间和签名关联证据，仅输出假设与 Issue 草稿。禁止给予 SSH、Docker、数据库写权限、生产令牌或自动发布权限。对外发布和变更均由人审批。

私下记录仓库与分支保护负责人、云主机与区域、DNS 与证书控制权、SSH 主机指纹和密钥保管位置、部署目录与卷、配置版本、R2 桶和生命周期、最近演练、监控空间与项目、邮件域和收件人、可选模板审批状态、额度账单与恢复联系人。真实值和恢复码放加密保管库，不写进 Git 或工单。
