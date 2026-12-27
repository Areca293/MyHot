# 告警转发

先查 [覆盖表](../../../docs/worker-alerts.md)。这只是转发器。原告警文案中的“通知 AI”在此配置下仅代表交给 Hub，没有自动排障。事件可能包含信源错误等内部信息，仅发送到授权的私有接收端。

1. 生产应用先启动，确认网络名。进入本目录，`umask 077; cp .env.example .env`，用 `openssl rand -hex 32` 生成 WEBHOOK_HUB_KEY，在应用和这里各填一次。应用 .env 另填 `WEBHOOK_HUB_URL=http://alert-bridge:8787/`。容器只加入应用现有网络，无宿主机端口。跨机器时请先配置私有 HTTPS 入口。
2. 主通道二选一。注册 [Resend](https://resend.com/features/email-api)，验证发送域的 DNS 记录，在 API Keys 创建仅发送密钥，填 RESEND_API_KEY、ALERT_EMAIL_PROVIDER=resend。测试发件人只向账户邮箱试发。免费额度按每天 100 封、每月 3000 封规划。或在 [Brevo](https://developers.brevo.com/docs/send-a-transactional-email) 验证发件人、启用交易邮件，创建 API Key，填 BREVO_API_KEY、ALERT_EMAIL_PROVIDER=brevo。两者都需 ALERT_EMAIL_FROM 和 ALERT_EMAIL_TO，填纯地址。无邮件服务可单独填 ALERT_WEBHOOK_URL，接收 JSON subject 和 text。未配置时仅记 disabled。
3. 可选 WhatsApp 必须先启用邮件。在 Meta WhatsApp Manager 申请单个正文变量 {{1}} 的通知模板，审批通过并取得收件人同意后填令牌、发送号码 ID、国际格式收件号码、模板名及对应语言。24 小时客服窗口外需用已获批模板，可能计费。只发压缩后的前 800 字符。失败独立记状态。
4. 本目录运行 `docker compose up -d --build`，回仓库根执行下方命令。检查日志中渠道状态及实际收件箱和垃圾邮件。

```bash
docker compose up -d --no-deps api worker
docker compose exec -T worker node scripts/test-alert-webhook.ts
docker compose exec -T worker node scripts/test-alert-webhook.ts --send-test
docker compose -f deploy/monitoring/alert-bridge/docker-compose.yml logs --tail 20
```

HTTP 200 表示接收后异步投递，不保证送达。每分钟最多 10 条新消息，超限返回 429。按路径和 ID 保留 24 小时、最多 4096 项，重启清空。没有持久化重试，进程中断或下游失败时可能丢信。状态 0 表示连接失败或超时。使用单实例，定期验证邮件，保留独立外部监控。
