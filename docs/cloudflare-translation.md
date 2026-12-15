# MyHOT 的 Cloudflare 免费翻译

## 路由与原有流程

MyHOT 的 API、网页和 PostgreSQL／pg-boss Worker 分开运行。`content.translate`（当 `POLICY.translateArticleBodies` 开启时译入简体中文）与 `content.translate-en-bodies`（当 `POLICY.translateEnglishBodies` 开启时将非英文精选正文译入英文）负责翻译允许展示全文的精选文章和 X 引用帖。`content.english` 处理现有标题、摘要、推荐理由、事件及报告的双语文案。有英文版时，编辑流程先生成原始英文文案，Worker 再翻译它。全文任务会保护链接、代码、图片与排版。重复采集沿用来源和文章判重。打开网页只读取已经保存的内容。

启用后，这些纯翻译入口预先读取已存译文和回执，未命中时按免费档路由：

```text
已存译文、片段缓存或回执 → Cloudflare GPT-OSS-20B（默认翻译首选） → Fortytwo / OpenRouter → Gemini → Groq → 延期
```

中文文案 Worker 每分钟检查标题、摘要和推荐理由，每次最多处理六批近期文案。单批没有合格译文时，未通过的文章按退避规则重试，Worker 继续处理其他就绪文案。分析队列积压时，中文补稿仍可直接用独立的 Cloudflare 配额，共享模型留给分析。独立启用 Cloudflare 翻译时也可沿用直连。升级中文文案提示词后，之前用尽尝试次数的未译文案有一次新的重试周期，已有译文和结果未知的回执继续保留。

英文已有的按文本哈希去重、全文已有的文章修订和 X 引用帖 ID 去重继续生效。新版正文片段按原文哈希、源语言、目标语言和提示版本复用。新版英文转中文文案也按内容与版本复用，具体发布仍写回文章修订。缓存保留 30 天。已有译文按原正常路径读取，没有迁移后批量重译。正文每批最多 16 段，通常限制在 3,500 字符以内。英文短文本每批最多 16 条、3,000 字符。Cloudflare 中文文案每批最多 8 条、多条合计最多 5,500 字符，仍受 4,096 输出 Tokens 上限和 Neurons 预留约束。重试的文案单独发送。长文保留分段和现有 60,000 字符上限。短文案原有双语方向保留，正文翻译目标由 `site/site.ts` 的 `POLICY.translateArticleBodies`（译入简体中文）与 `POLICY.translateEnglishBodies`（译入英文）控制，仍使用信源语言提示或自动判断。

每条输入携带 ID。校验会排除重复、未知 ID 和无效记录，保存可用译文，重试缺失记录。核对链接、代码占位符、金额、日期、百分比等数字，引号里的指令随原文翻译。模型的独立推理字段不写入正文或翻译回执。对语义、术语及数值归属仍应按真实样本人工验收。

分类、标签、评分、摘要生成、多来源归组与综述等沿用原编辑模型。标题与摘要由编辑模型生成以后，对**已有文案**的语言转换才进入翻译路由。GitHub、Hacker News 或社交内容通过已有信源与发布资格进入同一翻译流程。无需本地权重、推理服务或 Cloudflare Worker。

## 接口与费用保护

- 后端重用 OpenAI 兼容 HTTP 客户端，直连 `https://api.cloudflare.com/client/v4/accounts/{ACCOUNT_ID}/ai/v1/chat/completions`。模型固定为 `@cf/openai/gpt-oss-20b`，128,000 Tokens 上下文，发送 `reasoning_effort: low`、`temperature: 0.1`、`stream: false` 和 `max_tokens`。输出通过提示词约定 JSON 并在本地校验。Cloudflare 的通用 JSON 模式列表没有承诺该模型的严格 Schema。Responses API 支持 GPT-OSS，使用嵌套的 `reasoning.effort`，留作有真实兼容性证据后评估。 [模型](https://developers.cloudflare.com/workers-ai/models/gpt-oss-20b/) · [接口](https://developers.cloudflare.com/workers-ai/configuration/open-ai-compatibility/) · [JSON 模式](https://developers.cloudflare.com/workers-ai/features/json-mode/) · [Cloudflare SDK 的推理参数](https://github.com/cloudflare/agents/blob/main/docs/agents/models.md)
- 官方价格为每百万输入 18,182 Neurons、每百万输出 27,273 Neurons，相当于 $0.20／$0.30。Workers Free 每天 10,000 Neurons，UTC 00:00 重置。GPT-OSS-20B 属于 Text Generation，官方默认 300 RPM。耗光账户免费额度后，Workers Free 会拒绝推理。 [价格](https://developers.cloudflare.com/workers-ai/platform/pricing/) · [限流](https://developers.cloudflare.com/workers-ai/platform/limits/) · [错误码](https://developers.cloudflare.com/workers-ai/platform/errors/)
- PostgreSQL 用账户 ID 将全部该账户的 Worker 归入同一消耗范围。每次通过回执的事务加锁，按 UTF-8 字节加聊天模板余量估算输入，以整个输出上限预留输出和推理。应用默认 8,000／10,000 Neurons 软硬限额。成功返回后用 Token 用量校正。正常输出 Token 已含推理时只算一次。只有 `total_tokens` 能确认某个适配器单列推理时才合并。缺数、无法核对、超时和 5xx 保留预留。午夜前未结算且可能跨日的请求会在两边保守计入。服务重启后从同一份回执继续计数。
- 账户必须在控制台确认 Workers Free。通过只读的账户订阅 API 排查 Workers Paid 或 AI Gateway 订阅。同一进程合并并发核验，仅复用同一账户及凭据的成功结果。`CLOUDFLARE_BILLING_CACHE_TTL_SECONDS` 默认 120 秒，设为 0 逐次核验。402、5035、异常费用或计量不符立即失效。Free 的订阅可能是隐式的，空列表只有在控制台已确认且两个账户 ID 一致时才接受。网络超时、429 或 5xx 等临时前检失败会拒绝本次推理、释放预留并短暂冷却（15 秒起）；非 Free 订阅、格式不明确、鉴权拒绝、要求付费、非零费用或异常计量会记录日志并进入 15 分钟冷却后重新核验，不再写入需要人工清空的永久账单熔断（仅 OpenRouter 保留永久账单熔断）。套餐核验和推理之间仍可能发生账户变更，账户所有者应维持 Workers Free。 [订阅 API](https://developers.cloudflare.com/api/accounts/subscriptions/methods/get/) · [Workers 套餐](https://developers.cloudflare.com/workers/platform/pricing/)
- 临时 429 按 `Retry-After` 和有上限的退避停止给该账户发新请求。明确的 3036 冷却到下一个 UTC 额度周期。4006 有时表示免费额度用尽，有时表示推理容量不足，按上游错误说明区分。4006 明确说额度用尽且未给等待时间时，最多五分钟后可再检查，避免把 UTC 账本的重置时间当成上游解除限流的时间。鉴权或模型不可用冷却 15 分钟。5xx 最多重试一次，并进入现有健康熔断统计。超时和连接中断不在同一请求中重新向 Cloudflare 发送。格式错误、截断或全部译文无效可以切到免费备用。备用顺序复用该步骤原有模型选择和托管策略。只有官方端点、已确认免费套餐和现有允许列表中的 Gemini、Groq 路由可用。OpenRouter 仍执行原有零价元数据检查、精确模型与端点限制和请求的零价上限。所有路线不可用时保留原始资料，现有 Worker 继续处理抓取与其他任务。
- 本地 Neurons 仅覆盖共用本数据库的 MyHot Worker。其他应用、Playground、其他数据库及当前账户已有的用量应在 Cloudflare 控制台核对。标准直连接口的推理响应未承诺返回账户每日 Neurons 总账或账单。通过 Free 套餐的供应商硬停止保护共享额度，收到 3036 后 MyHot 当天停止该账户的推理。使用专门的 Workers Free 账户可避免别的应用挤占翻译额度。

## 配置与启动

可在 Cloudflare Dashboard 的 API Tokens 创建免费的自定义令牌，权限选 `Account → Account Analytics → Read`，账户范围选运行翻译的账户。填入后端的 `CLOUDFLARE_ANALYTICS_API_KEY` 后，Worker 每 15 分钟读取一次当前 UTC 日的官方 Neurons，后台也支持手动同步。 [Cloudflare Analytics 令牌设置](https://developers.cloudflare.com/analytics/graphql-api/getting-started/authentication/api-token-auth/)

分析服务可能延迟数分钟。令牌缺失、读取被拒，或官方查询暂时为空而本地已有用量时，后台继续显示本地账本。调用前的预算和预留额度始终以本地账本为准。

1. 在 [Cloudflare Dashboard](https://dash.cloudflare.com/) 选中账户，在 **Workers & Pages** 核对当前计划，在 **Manage Account → Billing** 核对订阅与账单，确认是 **Workers Free**、没有待生效的升级或用于该流量的 AI Gateway 预付计费。到 Compute 的 **Workers AI** 页面看模型及 Neurons 用量。 [价格和控制台入口](https://developers.cloudflare.com/workers-ai/platform/pricing/)
2. 在账户首页复制 **Account ID**，也可以从 Workers AI REST API 示例获取。 [查找 Account ID](https://developers.cloudflare.com/fundamentals/account/find-account-and-zone-ids/)
3. 在账户或个人主页的 **API Tokens** 创建令牌，限制到该账户。推理令牌使用 Workers AI REST API 模板，或授予 **Workers AI Read** 和 **Workers AI Edit**。订阅核验需要 **Billing Read**，可以用独立的只读令牌，也可以把该权限授予同一枚令牌。 [Workers AI REST 配置](https://developers.cloudflare.com/workers-ai/get-started/rest-api/) · [令牌权限](https://developers.cloudflare.com/fundamentals/api/reference/permissions/)
4. 在后端环境填写以下配置。Docker 的 API 与 Worker 已读取 `.env`。使用独立 `models.env` 时可把两个令牌放在那里。确认后启用翻译，推理继续受全局 `MODEL_CALLS_ENABLED` 开关控制。

```dotenv
CLOUDFLARE_ENABLED=true
CLOUDFLARE_ACCOUNT_ID=<32 位账户 ID>
CLOUDFLARE_WORKERS_FREE_ACCOUNT_ID=<刚在控制台核对的同一账户 ID>
CLOUDFLARE_API_KEY=<Workers AI 令牌>
CLOUDFLARE_BILLING_API_KEY=<Billing Read 令牌>
CLOUDFLARE_KILL_SWITCH=false
CLOUDFLARE_SOFT_NEURON_LIMIT=8000
CLOUDFLARE_DAILY_NEURON_LIMIT=10000
```

账户已核对为 Workers Free 且同一令牌同时拥有 Workers AI 与 Billing Read 权限时，可以设置 `CLOUDFLARE_WORKERS_FREE_ACCOUNT_ID=${CLOUDFLARE_ACCOUNT_ID}` 和 `CLOUDFLARE_BILLING_API_KEY=${CLOUDFLARE_API_KEY}`。Docker Compose 与本地 `npm run dev:worker` 均支持这两个引用，启用开关填写字面值 `CLOUDFLARE_ENABLED=true`。Worker 仍在推理前查询 Cloudflare 的订阅状态。

`AI_ROUTING_ENABLED=true`、`AI_FREE_TIER_ONLY=true` 和 `AI_FALLBACK_ENABLED=true` 使用三档免费路由。紧急停止可设 `CLOUDFLARE_KILL_SWITCH=true`，继续保留免费备用。`CLOUDFLARE_ENABLED=false` 则使用原有翻译路由。遇到账单或订阅异常时，可在控制台核对套餐、账单及令牌。冷却到期后，下一次推理前会重新核验账户订阅。

按照 [部署文档](deploy.md) 更新并运行迁移。Compose 可用 `docker compose up -d --build`。本机使用 `npm run db:migrate`，再分别启动 `npm run dev:api`、`npm run dev:worker` 和 `npm run dev:web`。在 `/admin/models` 的「模型与评测」查看 Cloudflare 卡片、近期单次延迟、任务和批大小、所选周期的请求与 Token 汇总、免费切换计数。`scripts/ai-usage.ts` 和后台都展示当前冷却及最近一次上游限流，回执记录供应商返回的错误码与 `Retry-After`。本地账本同时展示 UTC 今日估算余量和滚动 24 小时估算用量。缓存指标统计运行中实际复用或合并的条目。账户级实际 Neurons 与账单在 **Workers AI** 与 **Billing** 分别查看。

## 测试与上线验收

```sh
npm run typecheck
DATABASE_URL=postgres://127.0.0.1:5432/myhot_test npm test
npm run build -w @aihot/web && npm run test:web
node scripts/smoke.ts --base http://localhost:3000
```

`tests/cloudflare.test.ts` 使用本地模拟，核对固定 REST 请求、推理参数、用量、软硬限额、跨日、限流、熔断、免费切换、批次和发布。质量回归对照模拟译文，覆盖 `$12 million`、`$1.5 billion`、`128K tokens`、`550B parameters`、`0.5%`、日期、HTML 内的链接和代码、乱序 ID、注入式原文与错误输出。用 MyHot 已公开的 57 条历史双语文案、139 个字段做了离线比对。加入 `88 percent` 和 `88%` 的等价校验后，同一批样本通过数字及受保护文本校验。

2026 年 12 月 9 日，Workers Free 账户上的两次真实 Chat Completions 请求均返回 HTTP 200，接受 `reasoning_effort: low`，共返回 806 输入、263 输出、1,069 总 Tokens。服务返回独立的推理文本，未提供单列推理 Token。按响应中的 Token 数，本地估算合计 21.827491 Neurons。首批五条有四条通过，校验拦下了 `550B parameters` 被误译为 `5.5 亿参数`。正文批次加入数字占位符，复测只发送失败的一条，正确恢复 `550B`、`128K` 与原链接。账户实际算力和账单以 Cloudflare 控制台为准。

实际验收时，先确认控制台使用 Workers Free。暂停后台 Worker，使用同一份账本和 `AI_FALLBACK_ENABLED=false`，将两个应用上限设为 500，最多执行 10 次推理。通过保护路由提交小批样本，同时核对模型 ID、温度和低推理参数、结构、输出中的数值、Cloudflare 用量和账单。下面是一次小批请求的示例。应用层上限包含已发生的当日用量。每次逻辑调用因 5xx 最多产生两次推理请求，使用不同批次测试时应把重试计入 10 次上限。

```sh
CLOUDFLARE_ENABLED=true CLOUDFLARE_SOFT_NEURON_LIMIT=500 CLOUDFLARE_DAILY_NEURON_LIMIT=500 AI_FALLBACK_ENABLED=false \
  node --env-file=.env --input-type=module - <<'JS'
import { translateSegments } from './packages/backend/src/editorial/translation-cache.ts';
import { closeDb } from './packages/backend/src/db.ts';
try {
  console.log(await translateSegments({
    model: 'default', purpose: 'translate_body', subject: 'verification:cloudflare-finance',
    sourceLanguage: 'en', targetLanguage: 'zh-CN', valid: () => true,
    parts: ['$12 million and $1.5 billion', '550B parameters and a 128K token window', '0.5% on 2026-12-08'],
  }));
} finally { await closeDb(); }
JS
```

同时抽查项目已公开的新闻和历史译文。可从 Replit 的 Y2Q 公告、Allen AI 的 Asta Theorizer 帖、日文 ITmedia 技术新闻，以及当前 GitHub 和 Hacker News 信源各取一到两项。加入长段落、Markdown、URL、代码和包含指令的原文。检查事实、内容配对、是否漏译和推理痕迹。 [Replit 原帖](https://x.com/Replit/status/2129025803300258294) · [Allen AI 原帖](https://x.com/allen_ai/status/2128981079629684905) · [ITmedia 原文](https://kn.itmedia.co.jp/kn/article/2612/08/2000003789/)

## 容量评估

2026 年 12 月 1–7 日的 UTC 回执只统计四类翻译。实际有 5 个活跃日，共 412 次调用，每自然日约 59 次、每活跃日约 82 次。352 次返回用量，合计 454,055 输入与 229,072 输出 Tokens。报告期成功保存的英文文案为 3,415 条，每自然日约 488 条、每活跃日约 683 条。这是已测的文案条数，英文转中文、去重与不同类型正文的条数不能从该数字推定。该区间只有双语短文案回执。每次有用量的调用平均 1,290 输入、651 输出 Tokens。174 次有推理拆分，平均为 12.6 Tokens，Gemini 未报告该字段，各供应商的统计口径有差异。

| 原供应商 | 请求 | 已报告 Tokens |
| --- | ---: | ---: |
| Gemini | 231 | 324,429 |
| OpenRouter | 157 | 303,849 |
| Groq | 16 | 46,676 |
| 旧通用 GPT-OSS-120B 路由 | 8 | 8,173 |

基础值按历史输入／输出比例计算。压力估算假设分词与提示体积上升 10%，每次推理额外消耗可见输出的 30%，请求重试增加 5%，缓存节省先按零计。以历史有用量的平均请求等量迁移，每个成功批估计 1,419 输入、716 可见输出、215 推理 Tokens，合计约 2,350 Tokens。请求数按成功批加 5% 重试估算，线上上限控制仍按真实批大小与整笔预留判断。模拟输出的 Token 是测试数据，不进入容量估算。

| 负载 | 历史比例 Tokens | 基础 Neurons | 压力情景 Tokens | 压力情景请求／日 | 压力情景 Neurons | 免费额度占比 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 当前自然日日均 | 97,590 | 2,072 | 124,056 | 53 | 2,702 | 27.0% |
| 当前活跃日日均 | 136,625 | 2,901 | 173,677 | 74 | 3,783 | 37.8% |
| 活跃日两倍 | 273,250 | 5,801 | 347,353 | 148 | 7,566 | 75.7% |
| 活跃日三倍 | 409,875 | 8,702 | 521,030 | 222 | 11,349 | 113.5% |
| 活跃日五倍 | 683,125 | 14,503 | 868,383 | 370 | 18,916 | 189.2% |

历史比例下每日软限额约支持 37.7 万原负载 Tokens，硬限额约 47.1 万。压力情景下降到约 28.9 万和 36.1 万原负载 Tokens，分别约是当前活跃日的 2.1 倍和 2.6 倍。达到应用软限额后，常规翻译会走可用的免费备用或延期。若当前 7 天的流量全部迁移，旧供应商预计每自然日少承担约 97,590 Tokens，每 30 天约 293 万。回退次数、实际分词、缓存命中与推理都会改变结果。上线后应按同样四类翻译目的重新比较真实用量和每批成功条数。
