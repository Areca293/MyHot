# 按需预发布

需 Node 24、Docker Compose 2.24.4 以上。只在受控本机操作。以下命令从仓库根执行。首次生成私有配置，不覆盖已有文件。

```bash
node -e 'const fs=require("node:fs"), p="deploy/staging/.env.staging"; fs.writeFileSync(p,fs.readFileSync(p+".example","utf8").replaceAll("<random-hex>",()=>require("node:crypto").randomBytes(32).toString("hex")),{flag:"wx",mode:0o600})'
deploy/staging/compose.sh config --quiet
deploy/staging/compose.sh up -d --build --wait
```

默认访问 http://127.0.0.1:3100。需要换端口时编辑 .env.staging 的 STAGING_PORT。管理员密码仅在此文件中查看。空站检查可直接运行 `node scripts/smoke.ts --base http://127.0.0.1:3100`。

## 用真实数据检查迁移

将已校验的可信备份保存在仓库外。下方命令也能直接从未启动状态运行，会**替换原预发布数据库**。确保有两个库的空间。先在临时库恢复，清空管理员会话、队列、计划和待投递 Webhook，切换成功后删除旧预发布库，再跑 setup、启动应用并冒烟。迁移失败时保持停服，查错后重导。

```bash
deploy/staging/hydrate-from-dump.sh "$DUMP"
deploy/staging/compose.sh logs --tail 60 setup
deploy/staging/compose.sh ps -a
```

手动检查中英文列表和文章、归组、日报、后台登录与 /admin/runs。附件未导入，核对图片时区分历史文件缺失与程序异常。验收后执行 `deploy/staging/compose.sh --profile '*' down` 即可关机。若要彻底删除这次副本，确认项目和卷名后再在该命令末尾追加 `--volumes`，下次需重新灌库。

## 五条隔离要求

1. 只用本目录 compose.sh。锁定 myhot-staging，独立镜像和 staging_db、staging_data、staging_caddy 卷，不挂生产目录。
2. 生成新凭据。覆盖文件移除主栈 env_file，不复制生产 .env，不让 Web 接触数据库密钥。
3. 后端仅在内部网络。采集、模型、索引提交强制关闭，Worker 默认不启用，保持 manual-worker 停用。
4. 备份桶、Hub、Sentry 强制留空。只使用受控备份，不把用户数据、日志或预览地址公开。
5. 默认只开放本机回环。独立测试主机需要 HTTPS 时，先设置 STAGING_DOMAIN、STAGING_BASIC_USER 和用 `caddy hash-password` 得到的 STAGING_BASIC_HASH，再用 `deploy/staging/compose.sh --profile staging-https up -d`。仅在独立机器开放 80/443，核对未登录得 401、内部端点 404、响应带 noindex。未经脱敏的生产副本只在本机使用。
