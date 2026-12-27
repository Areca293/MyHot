# R2 备份与月度恢复演练

1. 在 [Cloudflare R2](https://developers.cloudflare.com/r2/get-started/s3/) 建私有 Standard 桶，关闭公开访问。创建仅限该桶的 Object Read & Write API Token，保存 Access Key ID 和 Secret Access Key。核对存储量和请求用量，保留周期不保证免费。
2. 在生产根目录 .env 私下填写以下五项。[S3 兼容接口](https://developers.cloudflare.com/r2/api/s3/api/) 使用 auto 地区，地址中桶名只出现一次。普通账户示例如下，特殊辖区按控制台端点替换。

```dotenv
DB_BACKUP_STORE_SECRET_ID=<Access Key ID>
DB_BACKUP_STORE_SECRET_KEY=<Secret Access Key>
DB_BACKUP_STORE_BUCKET=<桶名>
DB_BACKUP_STORE_REGION=auto
DB_BACKUP_STORE_DOMAIN=<账户ID>.r2.cloudflarestorage.com/<桶名>
```

3. 在桶的 Settings → [Object lifecycle rules](https://developers.cloudflare.com/r2/buckets/object-lifecycles/) 中设置 daily/ 7 天、weekly/ 28 天、monthly/ 90 天后删除，并对全桶设置 7 天后中止未完成分片。北京时间每天 04:10 仅写一个前缀，每月 1 日优先，其次周日。
4. 先诊断，再显式上传随机小对象、读回比对并删除。避开定时任务执行首次完整备份。后台任务仅在启动时注册，需重建 worker 使新配置生效。

```bash
docker compose run --rm --no-deps setup node scripts/check-backup-config.ts
docker compose run --rm --no-deps setup node scripts/check-backup-config.ts --probe-store
docker compose run --rm --no-deps setup node --input-type=module -e 'import { runBackup } from "@aihot/backend/operations/backup"; import { closeDb } from "@aihot/backend/db"; try { console.log((await runBackup()).objects) } catch { process.exitCode=1 } finally { await closeDb() }'
docker compose run --rm --no-deps setup node scripts/check-backup-config.ts --check-db
docker compose up -d --no-deps worker
```

5. 每月从桶下载同一时间戳的一组可信文件，核对 backup.last 中记录的 SHA-256。首选在隔离测试主机用 PostgreSQL 17 演练，只接受可信归档。默认用当前 Compose 的 db 服务，另建随机库，需要足够空间和建库权限。仅有数据库时省略 --files。本机客户端用 --source local，连接通过 PGHOST、PGPORT、PGUSER 和 .pgpass 配置。

```bash
deploy/verify-backup-restore.sh --dump "$DUMP" --files "$FILES"
```

核对最终 PASS、表行数、最近文章日期与日报日期、附件数是否符合备份时点，记录归档时间、耗时、数据缺口。程序中断后如未看到清理成功，先核实随机库名和归属。切勿将生产库作为恢复目标。
