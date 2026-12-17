# MyHOT 三档免费模型路由

## 路由顺序

| 档位 | 优先顺序 | 用途 |
| --- | --- | --- |
| 翻译专线 | Cloudflare GPT-OSS-20B | 默认作为翻译入口首选，充分利用每日专用免费 Neurons；耗尽或不可用且分析空闲时回退至下方三档。 |
| Tier 1 | Fortytwo → OpenRouter | 合规公开文本走 Fortytwo，OpenRouter 沿用已验证的免费池。 |
| Tier 2 | Gemini | 按任务选 Flash 或 Flash-Lite，支持图片。 |
| Tier 3 | Groq | 前两档无合格可用路线时尝试免费 GPT-OSS。 |
| Tier 4（可选溢出兜底） | OpenRouter 付费通道（`openrouter-paid`） | 默认关闭（`OPENROUTER_PAID_ENABLED=false`）。显式启用后，仅在 Tier 1–3 全部免费路线耗尽/冷却/不可用时自动溢出，受独立 Key、价格上限（`max_price`）及日/月美元熔断保护，见 [OpenRouter](openrouter.md#付费兜底通道tier-4)。 |

默认通用顺序由 `AI_PROVIDER_TIERS=fortytwo,openrouter;gemini,cloudflare;groq` 控制（未显式自定义 `AI_PROVIDER_TIERS` 且启用了 Cloudflare 时，翻译入口自动将 Cloudflare 置为第一优先；显式配置 `AI_PROVIDER_TIERS` 时按配置顺序执行）。三组须各含至少一家，五家各出现一次。已有每步环境变量和后台手动选择仍可指定该步主模型，后续候选按档位选择。已验证的缓存和回执优先复用。额度、能力、供应商状态与内容资格会让当前请求跳过不符合条件的模型。`AI_FREE_TIER_ONLY=true` 时只允许官方端点及各家受保护的免费模型。用 `AI_FALLBACK_ENABLED=false` 可停用自动备用尝试。关闭某家供应商时，其余厂商仍按档位运行。

## 启用

Fortytwo 默认关闭。先在账户控制台确认费用保护、核对允许发送的数据，再按接入文档配置。OpenRouter 和 Cloudflare 各自保留原有免费账户验证。 [Fortytwo](fortytwo.md) · [OpenRouter](openrouter.md) · [Cloudflare](cloudflare-translation.md)

在 [Google AI Studio](https://aistudio.google.com/apikey) 创建或选择一个项目，为 Gemini Developer API 创建 Key，确认项目仍处于 Free 档且未关联活跃的 Cloud Billing 账户。在 [AI Studio Rate Limits](https://aistudio.google.com/rate-limit) 核对三个模型的实际额度。Groq 在 [账户 Limits](https://console.groq.com/settings/limits) 核对套餐和额度，在 [API Keys](https://console.groq.com/keys) 管理密钥。Google 按项目计量，多把同项目的 Key 共用额度。Groq 按组织计量。所有运行同一站点的 Worker 都要使用同一个 PostgreSQL 和同一套限额配置。

在服务端的 `.env` 或私有 `models.env` 填密钥。把已核实的套餐开关设为 `true`。以下是 Gemini 和 Groq 都可用时的主配置，恢复既有部署可改回 `AI_ROUTING_ENABLED=false`。

```dotenv
AI_ROUTING_ENABLED=true
AI_FREE_TIER_ONLY=true
AI_FALLBACK_ENABLED=true
MODEL_CALLS_ENABLED=true
GEMINI_API_KEY=
GEMINI_FREE_TIER_CONFIRMED=true
GROQ_API_KEY=
GROQ_FREE_TIER_CONFIRMED=true
```

已有 `LLM_BASE_URL=https://api.groq.com/openai/v1` 的站点可沿用 `LLM_API_KEY`，并填写 `GROQ_FREE_TIER_CONFIRMED`。代理地址与 Key 不能混用，免费档模式只允许连接两个供应商的官方 HTTPS 地址。应用开关依据操作员填写的套餐确认和本地额度运行，套餐与付费权限由供应商控制台决定。请勿启用升级、后付费或额外的计费工具。检视 Google 对免费输入输出的数据用途以及适用地区的条款，仅处理有权发送的公开材料。Google 要求在欧洲经济区、瑞士或英国向用户提供适用的 API 客户端时使用 Paid Services。启用前确认部署符合条款。 [Gemini API 额外服务条款](https://aistudio.google.com/docs/terms) · [Gemini 地区可用性](https://aistudio.google.com/docs/available-regions)

Docker 更新先构建、应用迁移，再用 Compose 重建使用新代码和新环境变量的容器。单独更新已部署新版的模型配置时，运行 `docker compose up -d --force-recreate api worker`。采集继续沿用现有信源设置，首次使用可在确认信源后打开 `COLLECT_ENABLED`。

```sh
docker compose build
docker compose run --rm setup
docker compose up -d
docker compose exec -T worker node scripts/ai-usage.ts
```

本地运行用 `npm run db:migrate` 应用迁移，再运行 `npm run dev:api`、`npm run dev:worker` 和 `npm run dev:web`。用 `node --env-file=.env scripts/ai-usage.ts` 查看数据库里的本地额度。前端仍访问原有 HTTP API。 [完整部署说明](deploy.md)

## 模型与额度

| 能力 | Tier 2 的 Gemini 首选 | Tier 3 的 Groq 角色 |
| --- | --- | --- |
| 单条及批量预筛、双语短文案翻译 | `gemini-flash-lite-small`，可切 3.5 Flash-Lite | `groq-routine` |
| 评分、结构抽取、标题摘要、改词、归组、事件综述、全文或引用帖翻译 | `gemini-flash-lite`，可切 3.1 Flash-Lite | `groq-routine` |
| 周报和月报总述与栏目导读 | `gemini-flash`，可切两种 Flash-Lite | `groq-advanced` |
| 日报、采集、只读页面 | 既有规则和读取流程 | — |

三个 Gemini 档共用官方 OpenAI-compatible API。供应商负责结构化输出，应用继续按原有 Zod schema 校验结果。各任务仍可通过后台或 `PREFILTER_MODEL`、`DIGEST_MODEL` 等已有变量选择。英文短文案可用 `TRANSLATE_COPY_MODEL` 单独选择，既有的显式 `TRANSLATE_MODEL` 覆盖仍适用于没有单独配置的英文文案。3.8 档只接受 `report_weekly`、`report_monthly`。旧的 `DIGEST_MODEL=gemini-flash` 或后台选择会回到 3.5 档默认路线。Groq 默认使用 `openai/gpt-oss-120b`，含图请求会跳过不支持图片的模型。反馈仍走现有无模型转发，严格免费档使用文字重合度归组。 [Gemini 结构化输出](https://aistudio.google.com/docs/openai#structured-output) · [Groq 结构化输出](https://console.groq.com/docs/structured-outputs)

| API 模型 | 本地 RPM 软／硬 | 本地 TPM 软／硬 | 本地 RPD 软／硬 | 本地 TPD |
| --- | ---: | ---: | ---: | ---: |
| Gemini 3.1 Flash-Lite | 12 / 15 | 200,000 / 250,000 输入 | 400 / 500 | — |
| Gemini 3.5 Flash-Lite | 12 / 15 | 200,000 / 250,000 输入 | 400 / 500 | — |
| Gemini 3.8 Flash | 2 / 3 | 200,000 / 250,000 输入 | 4 / 6 | — |
| Groq GPT-OSS 120B 或 20B | 30 / 30 | 8,000 本地计入输入和输出 | 1,000 / 1,000 | 200,000 |

2026 年 12 月 3 日可见的两个 AI Studio 免费项目均显示，3.1 和 3.5 的账户上限各为 15 RPM、250,000 TPM、500 RPD，3.8 为 5 RPM、250,000 TPM、20 RPD。上线前应在实际密钥所属项目确认这些限额。应用为 3.8 留出更小的本地窗口。Google 按项目计量，每天按美国太平洋时间零点重置。Groq 按组织计量，本地日预算使用滚动 24 小时。 [Gemini 实际项目限额](https://aistudio.google.com/rate-limit) · [Groq 限额](https://console.groq.com/docs/rate-limits)

各档的模型 ID 和预算分别由 `GEMINI_SMALL_MODEL`、`GEMINI_FLASH_LITE_MODEL`、`GEMINI_FLASH_MODEL` 及相应的 `*_LIMITS` 控制。额度 JSON 支持 `rpm`、`tpm`、`rpd`、`tpd`、`softRpm`、`softTpm`、`softRpd`。省略字段使用默认值，零表示不设置该上限。不同角色使用同一 API ID 时共享计数，相关上限同时生效。`GEMINI_PROJECT_LIMITS` 和 `GROQ_ORG_LIMITS` 可再约束跨模型总额。

普通任务和报刊首次请求均受软限额约束。手动复评和可重试的临时故障能使用软硬上限之间的余量。3.8 对单个逻辑请求最多追加一次即时重试，所有尝试都受硬上限约束。额度检查、批次成员和请求回执在同一 PostgreSQL 事务内登记。发出请求前用输入估算预留，收到 usage 后按供应商数据核算。图片使用按张估算，Groq 输出也先估算。超时后未知的请求和缺少 usage 的失败保留保守估算。供应商侧其他应用消耗、实际 Token 超过估算和服务端容量变化都可能造成 429，已知的重试窗口保存在数据库中。内容安全拒绝按现有规则处理。

## 预筛与恢复

Groq 的单篇预筛通过提示词传入 JSON Schema，并在本地校验完整结构和分类枚举。批量预筛与其他已启用严格结构化输出的步骤保留各自的供应商参数。Groq 回执会保留 `json_validate_failed` 和请求 ID，避免将服务商返回的原始生成内容写入日志。

当可用路线都因预算或供应商限流而暂停，编辑任务最迟在五分钟后具备重试资格，由现有定时队列自动接手。每个模型仍按自己的预算和冷却窗口准入。升级后，仍在等待旧限流窗口的稿件也会进入定时复查。已经完成的步骤复用回执，达到精选条件的稿件走首页和已启用的通知渠道。

采集仍在 pg-boss 上按各信源自身的间隔运行。原始记录提交后，`content.prefilter` 批量读取可预筛的文章。托管和自选模型都可用 `PREFILTER_BATCH_SIZE` 设置每组数量，上限 20，设为 1 可逐条处理。未设置时沿用 `AI_BATCH_SIZE`，默认每组至多 20 条，按当前 TPM 余量、输入长度、输出空间及 `AI_BATCH_INPUT_TOKENS` 缩小。小批次可能走原有逐条请求。批次输出按内容键和校验字段识别对应条目，缺失、重复、错配或没有正文证据的 BLOCK 会回到单条预筛。合法结果先保存，再进入原有分析链。重启后按持久回执恢复有效结果。旧版本的分析和人工结果仍以文章版本号校验，采集端的 URL、来源 ID 和历史内容版本去重继续复用。

标题和摘要仍基于原文生成，首评距入选线不超过 12 分时才发第二条独立评分请求。榜单、出刊频率和站点输入输出接口沿用原有实现。英文翻译继续批量完成，已失败的单条文本按原有队列重试。API 的本地缓存钥匙包含模型、输入、提示词和结构化参数，文案或结构变化会产生新的钥匙。

后台 **模型与评测** 查看各步骤实发调用、输入输出量和延迟，**运行** 查看回执、失败原因和请求 ID。`scripts/ai-usage.ts` 按模型和任务汇总过去 24 小时的尝试、结果、重试、备用尝试、输入、完成及推理 Tokens、批次大小和 P95 延迟，同时给出模型及项目/组织级的本地余量。Worker 的 `ai.cache_hit` 事件可用于统计复用次数。额度诊断中 `actual_completion` 是服务商上报的完成 Tokens，若推理在其中则无需再加一遍 `reported_reasoning`。

## 较早负载样本（11 月至 12 月 3 日）

三档路由上线前较新的七天样本与容量估算见 [Fortytwo 容量核对](fortytwo.md#七天容量核对)。

### 数据库实测（北京时间）

- 当前启用 18 个信源，间隔 47–60 分钟。配置对应约 439 次信源抓取/日，调度每分钟检查一次。近 14 日数据库记录 1,535 次抓取运行，其中 1,146 次成功，每次成功抓取平均新增 0.35 篇，按全部运行计算为 0.26 篇。期间存在停跑和失败时段。
- 11 月 16–26 日每天新增 1–150 篇，均值约 54 篇。12 月 3 日观察到 167 篇新增。采集轮次与 AI 请求量没有固定比例，重复内容不触发新分析，预筛拦下的文章通常只花一条请求，通过的文章最多先花五次（预筛、两次评分、结构、写作），之后按需归组、翻译、综述。周报和月报导读各每期最多一次主请求，日报零次。
- 12 月 3 日观察到 Groq 189 次请求，其中 76 次是同一逻辑回执在当天的后续尝试。87 次 429 命中 8,000 TPM，12 次命中 200,000 TPD。服务端有 usage 的请求累计 240,684 个输入 Tokens、21,601 个完成 Tokens。分钟限额通常先于请求数耗尽，多次 429 和相同回执后续尝试放大了消耗。近 30 日按文章版本取最新判断，共 292 次通过、27 次拦截、2 次待定。
- 历史 760 次请求的峰值来自部署旧模型，包含 27 次同日重复回执尝试。近 14 日有 333 次旧模型预筛尝试失败且无 usage。两个历史数字不用于推算 Groq 实测消耗。
- 两次评分按规则独立运行。结构抽取与评分无依赖，因此以前会并行发送，Groq 的进程内限流无法约束其他 Worker；新路由在发出请求前统一登记。数据库中的文章 ID、内容版本和回执表明现有系统具备去重机制，无法仅凭回执证明旧高峰期间所有时段都只有一个 Worker。

| Groq 用量样本 | 平均输入 Tokens | 平均完成 Tokens | 其中平均推理 Tokens |
| --- | ---: | ---: | ---: |
| 预筛 | 1,680 | 45 | 17 |
| 评分（每次） | 3,729 | 251 | 234 |
| 结构 | 3,530 | 508 | 350 |
| 理解写作 | 5,429 | 488 | 304 |
| 初次归组 | 2,888 | 174 | 56 |
| 英文版文案翻译 | 1,129 | 328 | 49 |
| 事件综述 | 922 | 177 | 55 |

### 3.8 Flash 调度核对（都柏林时间）

- 12 月 3 日 21:41:43 开始的十分钟，`receipt_attempts` 记录 15 次发出，全部属于 `story_digest`，其中 8 次是重试。该段的 12 次失败返回 503，3 次超时留下未知结果。此后还有 1 次 503。回执统计应用发出的尝试数，供应商侧实际扣额由 AI Studio 计量。
- 调整后，常规事件综述归到 3.5 档，3.8 只处理周报、月报的总述与栏目导读。一次日常成刊通常只需要一条主请求，翻译按稿件和刊期的已有文案另行排到轻量档。
