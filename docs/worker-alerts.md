# 后台告警覆盖

北京时间每 10 分钟的 ops.alerts 负责事件检查，09:00 的 ops.digest 汇总跟进。API 独立检查 Worker。通知使用 WEBHOOK_HUB_URL 和 WEBHOOK_HUB_KEY。缺少任一项时只有本地日志。平台收到 200 只表示中转已接收，仍需监控邮件送达。

| 风险 | 检查与处置 |
| --- | --- |
| Worker 停止 | API 每 5 分钟查已有心跳，过期 30 分钟报停，恢复再告知。从未写入心跳时须人工查容器 |
| 停止收录 | contentCollection 区分无新稿与采集停止，核查收录开关和代理 |
| 信源故障 | sourcesFailing 按最近结果检查至少 50 个且占比至少 15%，区分供应商失败 |
| 处理积压或失败 | contentProcessing 检查内容处理，查看模型和回执 |
| 精选卡住 | selectedGrouping 检查待归组稿件 |
| 日报缺期 | dailyReportFindings 检查日报，周月报另查 reports.compose |
| 备份失败 | backupAge 追踪最后成功或首次尝试，超过 50 小时升级；未配置时不运行 |
| 模型熔断、余额不足 | providerFindings 和 providerBalanceFindings 检查额度、拒绝及可同步的余额 |
| 定时任务失败 | worker-alerts 检查最近 50 小时内最后两次已结束记录，均失败即报。覆盖 ops.backup、reports.compose、content.sweep、sources.schedule。跳过和成功会打断连续失败 |
| 队列阻塞 | 原 waitingQueues 将超过 2 小时的等待列入跟进。模块将已开启采集的 sources.fetch、已开启模型的 content.prefilter、content.analyze、events.group 中到期等待超过 2 小时的任务升级为即时告警 |

模块使用现有事件去重与恢复逻辑。定时器本身停止、API 与 Worker 同时不可用或整机断网时，本机通知可能一起失效，须另配独立云端探活。
