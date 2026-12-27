# 外部可用性监控

选一个平台，验证通知邮箱。按 [清单](monitors.json) 在域名根地址后拼接路径，逐项创建 HTTPS GET，期望 200。清单是配置参考，不是第三方导入格式。

| 路径 | 类型与匹配原文 | 含义 |
| --- | --- | --- |
| / | Keyword，MyHOT | 英文首页、证书 |
| /zh | HTTP | 中文入口 |
| /healthz | HTTP | Web 进程 |
| /api/readyz | Keyword，"ok":true | 数据库及通知监听就绪 |
| /api/health | Keyword，"db":"ok" | 数据库正常，版本由脚本核对 |
| /api/v1/items?mode=all&limit=1 | Keyword，"items" | 匿名读接口，允许空列表 |

- [Better Stack](https://betterstack.com/docs/uptime/monitoring-start/) 的 Uptime → Monitors → Create monitor，使用 6/10 个免费监控位。前五项每 3 分钟，末项每 10 分钟。选择关键词不存在时失败或状态码检查，关联邮件通知策略。
- [UptimeRobot](https://uptimerobot.com/pricing/) 的 New Monitor 选择 HTTP(s) 或 Keyword，使用 6/50 项。前五项每 5 分钟，末项每 10 分钟，关联经验证的 Alert Contact。核对当前计划适用范围。
- 有高级设置时禁用重定向，连续失败 2–3 次才通知，恢复立即通知，首页开启证书到期前 14 天邮件。免费档可能仅支持默认失败确认和 2xx 判定，UptimeRobot 的证书到期提醒需付费。若控制台无此选项，另在有通知的云端定时任务每日运行下方命令，非零退出时告警。无需常开个人电脑。
- 发测试邮件后复制一个临时监控，设置首页不存在的关键词。收到故障邮件后改回 MyHOT，核实恢复邮件、时间和域名，再删除临时监控。不要停生产做测试。

```bash
node scripts/check-public-endpoints.ts --base https://myhot.xyz --timeout 10000 --json
```

脚本不跟随重定向。days 为 TLS 剩余整天，首页不超过 14 天即失败，HTTP 演练为空。状态、正文或版本异常也返回非零。日后有独立 VPS 时可在其上部署 Uptime Kuma，限制管理入口，通过 HTTP(s) 和 Keyword 重建同一清单，配置 SMTP、重试和证书通知，双跑核对后再切换。
