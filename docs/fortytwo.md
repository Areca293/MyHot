# MyHOT 的 Fortytwo 免费路线

MyHOT 通过 `https://api.fortytwo.network/v1/chat/completions` 直连 `deepseek/deepseek-v4.1-flash-1017:free`。截至 2026 年 12 月 11 日，输入、缓存输入和输出的官方单价均为 $0。上下文为 1,048,576 Tokens，最大模型输出为 262,144 Tokens。MyHOT 沿用各任务原有的提示、Zod 校验和输出预算，结构化请求发送 `response_format.json_schema.strict=true`。请求使用 `max_tokens`、顶层 `reasoning_effort` 和 `stream:false`，超时最多 120 秒。推理文本留在供应商响应中，回执只保留答案和用量。 [接口](https://docs.fortytwo.network/apis/chat-completions) · [模型](https://docs.fortytwo.network/docs/models) · [定价](https://docs.fortytwo.network/docs/pricing)

## 启用

1. 在 Fortytwo 控制台核对专用 Key 所属账户与免费模型限额。确认 Auto-reload 已关闭，并在账户或 Key 层禁止 Web Search。用无可付费余额的专用账户进一步约束实际支出。账户的 $0 月消费上限会挡住所有新请求。通过账户政策确认可使用免费推理后，才填写下方账户确认项。MyHOT 仅读取模型目录和公开价格，计费设置由账户持有人管理。 [账户和 Logs](https://docs.fortytwo.network/docs/access) · [Web Search 账户限制](https://docs.fortytwo.network/docs/data-handling#web-search)
2. 审核需要发送的任务及其完整输入。Fortytwo 免费版会保留输入和输出并用于训练。仅将全链路输入都符合公开性、权利和隐私要求的用途填入 `FORTYTWO_PUBLIC_PURPOSES`。这项确认适用于该用途所有来源、提示、历史上下文和批次。保持未经审核的用途为空。应用排除反馈、未知用途、图片及常见邮箱、电话和凭据格式。格式检查无法识别任意个人姓名或秘密，启用的流程需在来源和内容环节保证这一条件。 [数据处理](https://docs.fortytwo.network/docs/data-handling)
3. 将配置写入后端 `.env`。相同账户的所有 Worker 使用同一 PostgreSQL、同一个稳定的 `FORTYTWO_ACCOUNT_ID` 和额度配置，即使使用不同 Key。账户标签可自定，不含密钥。确认后启用 Worker 的模型调用。

```dotenv
AI_ROUTING_ENABLED=true
AI_FREE_TIER_ONLY=true
AI_FALLBACK_ENABLED=true
FORTYTWO_ENABLED=true
FORTYTWO_API_KEY=
FORTYTWO_ACCOUNT_ID=myhot-free-account
FORTYTWO_ACCOUNT_CONFIRMED=true
FORTYTWO_PUBLIC_PURPOSES=
MODEL_CALLS_ENABLED=true
```

用途检查以回执 `purpose` 为单位。例如独立审核过的中文短文案可配置 `translate_copy_zh`，预筛单条和批次分别为 `prefilter_article,prefilter_batch`，摘要为 `summarize_article`。完整登记见 `fortytwo-policy.ts` 的 `FORTYTWO_PURPOSES`（`editorial/models.ts` 中保留用于历史统计的旧 `group_article`、`group_signal` 等用途不在登记表中）。选填 `FORTYTWO_REASONING_BY_PURPOSE` 可按 JSON 指定个别用途的推理等级；单个未识别或已退役的用途键会被忽略并输出配置提醒，不会拖垮其他有效用途；单个已知用途填写非法等级仅阻止该用途；JSON 语法错误或非对象才会阻断整条 Fortytwo 路线。`FORTYTWO_REASONING_EFFORT` 可提供统一默认（留空视为未设置）。省略时，翻译和预筛用 `none`，结构抽取、摘要和写作用 `low`，评分、归组与综述用 `medium`，周报和月报用 `high`。每档包含有限的推理输出余量，仍受请求输出和额度约束。`FORTYTWO_INPUT_LIMIT`、`FORTYTWO_OUTPUT_LIMIT` 可下调模型容量。`FORTYTWO_MODEL` 和 `FORTYTWO_BASE_URL` 如填写，值须与官方固定值一致。

修改 `.env` 后、重启 Worker 前，可运行 `node --env-file=.env scripts/ai-usage.ts --check-config` 离线校验 Fortytwo 及其他供应商配置（发现错误、未识别键或同能力合并/批处理用途漏配时返回非零退出码）；运行 `node --env-file=.env scripts/ai-usage.ts --fortytwo-price` 可即时核验官方免费模型目录与零价表。Worker 启动日志、后台「模型与用量」页和 `scripts/ai-usage.ts` 也会直接展示配置提醒及零价核验失败原因（例如免费模型已从目录中下架）。

需要逐条审核一批积压材料时，可设置 `FORTYTWO_REVIEWED_INPUTS`。它接受逗号分隔的 `fortytwoInputFingerprint(purpose, subject, system, user)`。只有用途也已获准、且完整提示和输入匹配指纹的请求才发给 Fortytwo。原文更新后需重新审核。显式设为空会挡住该供应商的所有推理请求。未匹配的稿件沿既有免费路由继续处理。

## 额度与恢复

| 计量 | 软限额 | 硬限额 |
| --- | ---: | ---: |
| 滚动 1 分钟请求 | 9 | 10 |
| 滚动 1 小时请求 | 240 | 250 |
| 滚动 1 小时未缓存输入 | 475,000 | 500,000 |
| 滚动 1 小时输出 | 95,000 | 100,000 |
| 本地近 24 小时未缓存输入 | 2,850,000 | 3,000,000 |
| 本地近 24 小时输出 | 950,000 | 1,000,000 |

使用 `FORTYTWO_LIMITS` 的 `hard`、`soft` JSON 分别设置 `rpm,rph,hourlyInput,hourlyOutput,dailyInput,dailyOutput`。未填写的字段取默认值，硬限额最多为官方 Free 档数值。文件中的近 24 小时是应用窗口。官方未公开每日 Token 的重置机制或独立 RPD 上限，账户实际额度以控制台和服务端限流为准。 [官方额度](https://docs.fortytwo.network/docs/limits)

PostgreSQL 在回执事务中按供应商串行预留，输入先按 UTF-8 字节加聊天模板余量估算，输出预留整个上限。服务端返回后按实际完成 Tokens 和扣除缓存的输入校正。缺少缓存字段时保守保留全部输入，推理 Tokens 属于完成 Tokens。明确在准入前拒绝的请求释放额度。502、504、可能送达的网络中断和用量缺失保留相应预留。供应商控制台同时包含其他应用的用量。

`rate_limit_exceeded` 暂停该账户模型，`concurrency_limit_exceeded` 降低共享本地并发并在冷却后恢复。当 Fortytwo 仍有小时与日额度余量时，普通请求遇到本地并发预留或 1 分钟 RPM 软/硬上限会短暂等待或按重置时间延期重排，避免直接泄洪消耗下层供应商的日额度；小时或日额度用尽、优先请求、用途/能力不匹配或服务商异常时继续沿三档路由回退。鉴权与账单限制作用于账户，模型下架重新查目录，容量告警作用于该供应商路线。冷却遵守 `Retry-After`，无明确间隔时使用有限退避。已可能到达供应商的请求立即审计，健康故障和半开探测沿用现有熔断。免费路线全部耗尽时，任务按现有队列重试计划延期，或返回可控错误。 [错误码](https://docs.fortytwo.network/docs/errors)

## 费用核对

- 每次出站推理经过同一份回执和预算阀。最多每五分钟复核认证目录与官方实时价格表。目录只核对模型可用性，价格表核对未缓存输入、缓存输入及输出分别为零。过期证据、目录下架、非零价格或无法读取证据会阻止新调用。
- 出站白名单限制固定免费 ID、HTTPS 端点、纯文本及结构化参数。联网、文件、工具、插件、代理回退和附加供应商参数无发送入口。OpenRouter、Gemini、Cloudflare 和 Groq 继续各自的免费保护。
- 回执用 `x-request-id` 对应控制台 Logs。官方 API 的标准成功响应提供模型与 Token 用量，常规成功依据零价政策放行，实际费用保持空白并可随时按 Logs 对账。出现无法验证的模型、用量、服务端工具、非零费用或传输中断时，会保留该次预留额度、使本地价格缓存失效并进入短暂冷却（异常/传输中断 60 秒起、非零费用 5 分钟起），冷却后重新核验官方零价表与目录再决定是否放行，不再触发需要人工解除的永久账单熔断（仅 OpenRouter 保留永久账单熔断）。
- 查看 `node --env-file=.env scripts/ai-usage.ts --fortytwo-pending`，在控制台 Logs 按 Key、时间和请求 ID 核对。把核实的记录写到仓库外的私有 JSON，格式为 `[{"id":123,"requestId":"控制台的请求 ID","cost":"0.000000"}]`，运行 `node --env-file=.env scripts/ai-usage.ts --fortytwo-reconcile /path/to/verified.json`。只有 PostgreSQL 中同账户的回执可写入。每条匹配记录独立保存，命令会列出冲突的回执 ID。连接中断未记录 ID 时，须用账户、Key 和时间确认唯一匹配后再登记。仍无法确认的回执继续挂起并联系供应商。
- 对账结果保存在回执中。发现非零费用时，应在控制台核对账单、密钥和模型。冷却到期后再次核验零价与目录，结果未知的请求按现有回执恢复策略处理。

既有「模型与评测」页展示 Fortytwo 的本地滚动额度、核价状态、账单待核对、熔断与回退记录。按任务的成功率和 p50/p95 延迟沿用现有回执统计。输入、缓存输入、未缓存输入、输出、推理与总用量来自供应商计量。缺少缓存拆分时，仅额度账本使用保守估算。费用是已核对请求的金额合计，覆盖量见费用提示。无需创建新库表。

## 七天容量核对

2026 年 12 月 4–10 日（UTC）从 MyHot 运行库只读统计 模型调用回执。共 12,777 次尝试，11,465 次带 Token 计量。计量字段缺失的尝试计入调用次数。各供应商的分词和缓存可见性不同。

| 供应商 | 实际尝试 / 有计量 | 日均已记未缓存输入 | 日均已记输出 | 容量与余量 |
| --- | ---: | ---: | ---: | --- |
| Fortytwo | 0 / 0 | — | — | 以历史 3,300–4,300 未缓存输入/次估算，日软额度约 660–860 次相似任务。若无任何缓存、沿用旧模型的总输入或分词增加，按约 4,700 输入/次作压力估算，约 600 次/日和约 100 次/小时。 |
| OpenRouter | 5,035 / 4,962 | 2,665,292 | 170,842 | 5 天达到部署软限额 990 次，余 10 次本地硬额度。Tier 1 由 Fortytwo 先承接合规文本后，白天突发仍可能碰到共享 18 RPM 软限额。 |
| Gemini | 6,887 / 5,731 | 3,174,414 | 146,609 | 现有两个 Lite 角色实发约 980 次/日。按示例配置合计 800 软／1,000 硬请求/日，历史常逼近硬上限。实际限额请按项目核对。Flash 留给周月报。 |
| Cloudflare | 195 / 193 | 23,788 | 18,430 | 有调用的 12 月 9 日，按响应估算约 6,546 Neurons，余约 1,454／3,454 软／硬。按该日的批次比例，8,000 Neurons 约覆盖 235 次有计量的同规模翻译。 |
| Groq | 660 / 579 | 128,807 | 15,127 | 按 200,000 TPD 对照日均实际总输入（含缓存）和输出约 160,610，估算余约 39,390。按约 1,940 总 Tokens/次，日上限约 100 次同规模调用。高负载日剩余更低，亦受 8,000 TPM 限制。 |

最高日 2,273 次，已记未缓存输入最高 832 万，输出最高 55.8 万。自然小时分桶峰值 980 次和 348 万未缓存输入，短时回退与延期都有实际压力。评分、结构抽取和内容理解合计 6,753 次，约占 53%。以接近满软限额的 Fortytwo 600 次与 OpenRouter 990 次估算，平均约 1,825 次的旧负载还有约 235 次流向后续档，最高请求日约 683 次。该情景假设足量合规文本、路由可用和负载可跨小时排队，每次回退与重试都会改变结果。输入预留、文本资格、输出推理与供应商等待时间会压低可用量。
