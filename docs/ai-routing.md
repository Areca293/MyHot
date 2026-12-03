# Gemini 与 Groq 免费档路由

## 启用

在 [Google AI Studio](https://aistudio.google.com/apikey) 创建或选择一个项目，为 Gemini Developer API 创建 Key，确认项目仍处于 Free 档且未关联活跃的 Cloud Billing 账户。在 [AI Studio Rate Limits](https://aistudio.google.com/rate-limit) 核对两个模型的实际额度。Groq 在 [账户 Limits](https://console.groq.com/settings/limits) 核对套餐和额度，在 [API Keys](https://console.groq.com/keys) 管理密钥。Google 按项目计量，多把同项目的 Key 共用额度。Groq 按组织计量。所有运行同一站点的 Worker 都要使用同一个 PostgreSQL 和同一套限额配置。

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

Docker 更新时先应用迁移，再重启运行应用的容器。新站也可按部署指南一次启动。采集继续沿用现有信源设置，首次使用可在确认信源后打开 `COLLECT_ENABLED`。

```sh
docker compose build
docker compose run --rm setup
docker compose up -d
docker compose exec -T worker node scripts/ai-usage.ts
```

本地运行用 `npm run db:migrate` 应用迁移，再运行 `npm run dev:api`、`npm run dev:worker` 和 `npm run dev:web`。用 `node --env-file=.env scripts/ai-usage.ts` 查看数据库里的本地额度。前端仍访问原有 HTTP API。 [完整部署说明](deploy.md)

## 模型与额度

| 能力 | 默认模型 | 备用模型 |
| --- | --- | --- |
| 预筛、评分、结构抽取、标题摘要、稿件改词、初次归组、翻译 | `gemini-flash-lite` → `gemini-3.5-flash-lite` | `groq-routine` → `openai/gpt-oss-120b` |
| 独立归组复核、事件综述、周报和月报导读 | `gemini-flash` → `gemini-3.8-flash` | `groq-advanced` → `openai/gpt-oss-120b` |
| 日报、采集、只读页面 | 使用现有流程 | — |

这两款 Gemini 都通过官方 OpenAI-compatible API 调用，结构化输出通过 Gemini 返回和应用原有 Zod 校验两道检查。模型可通过四个 `*_MODEL` 环境变量替换，步骤可继续由后台和 `PREFILTER_MODEL`、`DIGEST_MODEL` 等现有变量覆盖。在严格免费档模式中，原有未托管的模型选择会返回受控的不可用错误。保留现有 Groq 120B 作为两条路线的备用，20B 可配置为常规备用，接入后用 SelectBench 复核选择标准。含图输入需要支持视觉的备用模型，无可用视觉模型时等候。含私人信息的反馈使用既有无模型转发路径。严格免费档使用已有的文字重合度归组路径，外部付费向量调用关闭，依赖向量的讨论帖归组能力随之受限。 [Gemini 模型列表](https://aistudio.google.com/docs/models) · [Gemini 兼容接口与结构化输出](https://aistudio.google.com/docs/openai#structured-output) · [Groq 模型列表](https://console.groq.com/docs/models) · [Groq 严格结构化模式](https://console.groq.com/docs/structured-outputs)

| API 模型 | RPM 软／硬 | TPM 软／硬 | RPD 软／硬 | TPD |
| --- | ---: | ---: | ---: | ---: |
| Gemini Flash-Lite | 12 / 15 | 200,000 / 250,000 输入 | 400 / 500 | — |
| Gemini Flash | 4 / 5 | 200,000 / 250,000 输入 | 16 / 20 | — |
| Groq GPT-OSS 120B 或 20B | 30 / 30 | 8,000 本地计入输入和输出 | 1,000 / 1,000 | 200,000 |

四个角色各有一个 `*_LIMITS` JSON 对象，可覆盖 `rpm`、`tpm`、`rpd`、`tpd`、`softRpm`、`softTpm`、`softRpd`，没写的字段沿用默认值，零表示不施加该上限。以不同角色使用同一 API 模型时共享计数，两个角色的上限一并生效。已知项目或组织有额外共享限制时，在 `GEMINI_PROJECT_LIMITS` 或 `GROQ_ORG_LIMITS` 用同样的字段设置，默认不加额外的跨模型限制。Gemini 每天按美国太平洋时间零点重置，含夏令时。分钟预算使用滚动 60 秒窗口。Groq 的本地日预算使用滚动 24 小时，优先遵守服务端 429 给出的冷却和重置时间。以供应商控制台为准，配额可随账户或套餐变化。 [Gemini 限额](https://aistudio.google.com/docs/rate-limits) · [Groq 限额和响应头](https://console.groq.com/docs/rate-limits)

普通任务达到软限制时转备用或延后。站点的定期周报/月报导读、手动文章复评和已确认的临时故障重试可使用软硬上限之间的空间。额度检查、批次成员和请求回执在同一 PostgreSQL 事务内登记。发出请求前用输入估算预留，收到 usage 后按供应商数据核算。图片使用按张估算，Groq 输出也先估算。超时后未知的请求和缺少 usage 的失败保留保守估算。供应商侧其他应用消耗、实际 Token 超过估算和服务端容量变化都可能造成 429，已知的重试窗口保存在数据库中。内容安全拒绝按现有规则处理。

## 预筛与恢复

采集仍在 pg-boss 上按各信源自身的间隔运行。原始记录提交后，`content.prefilter` 批量读取可预筛的文章。默认每组至多 20 条，按当前 TPM 余量、输入长度、输出空间及 `AI_BATCH_INPUT_TOKENS` 缩小。小批次可能走原有逐条请求。批次输出按内容键和校验字段识别对应条目，缺失、重复、错配或没有正文证据的 BLOCK 会回到单条预筛。合法结果先保存，再进入原有分析链。重启后按持久回执恢复有效结果。旧版本的分析和人工结果仍以文章版本号校验，采集端的 URL、来源 ID 和历史内容版本去重继续复用。

标题和摘要仍基于原文生成，评分仍为两次相互独立的请求。筛选策略、榜单、出刊频率和站点输入输出接口沿用原有实现。英文翻译继续批量完成，已失败的单条文本按原有队列重试。API 的本地缓存钥匙包含模型、输入、提示词和结构化参数，文案或结构变化会产生新的钥匙。

后台 **模型与评测** 查看各步骤实发调用、输入输出量和延迟，**运行** 查看回执、失败原因和请求 ID。`scripts/ai-usage.ts` 按模型和任务汇总过去 24 小时的尝试、结果、重试、备用尝试、输入、完成及推理 Tokens、批次大小和 P95 延迟，同时给出模型及项目/组织级的本地余量。Worker 的 `ai.cache_hit` 事件可用于统计复用次数。额度诊断中 `actual_completion` 是服务商上报的完成 Tokens，若推理在其中则无需再加一遍 `reported_reasoning`。

## AIHOT 当前负载与额度估算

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

### 每日情景估算

以下是按上述样本和现有排程建模的工作量需求，实际发送量受模型额度限制。常规步骤假设每天有 55 / 110 / 165 条新预筛任务、50 / 100 / 150 条进入完整分析、20 / 45 / 75 次初次归组、8 / 16 / 30 次翻译。预筛按每组约 4 / 5 / 5 条计算，当前新增分布、文本长度和可用额度会改变实际组合。周期性翻译批次和长文分段占用会因文章分布变化。高难度需求含综述、归组复核与低频成刊，预估每次约 1,200 输入和 240 完成 Tokens，报告导读可能明显高于此数。请求量未扣除重复内容或成功缓存的命中增益，避免把测试样例当成生产命中率。

| 每日负载 | 原常规请求 | 批量后常规请求 | 预计额外重试 | Flash-Lite 需求 / 400 | Flash 需求 / 16 | 常规输入 Tokens 原 → 新 | 常规完成 Tokens 原 → 新 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 正常 | 283 | 242 | 8 | 250 / 400（63%） | 8 / 16（50%） | 0.980M → 0.947M | 83k → 85k |
| 高 | 571 | 483 | 39 | 522 / 400（131%） | 18 / 16（113%） | 1.975M → 1.904M | 168k → 170k |
| 极端 | 870 | 738 | 111 | 849 / 400（212%） | 36 / 16（225%） | 2.990M → 2.885M | 255k → 258k |

预筛合并预计每天省 41 / 88 / 132 次请求，主要省下重复系统提示词。批量输出因条目键和证据校验略有增长。正常负载的常规需求平均约 10 次/小时，完全没有凑出批次时仍约 283 次/日（另计重试）。一次抓取集中带回多篇时，短时请求可能超过 12 RPM，调度会把请求分摊到后续窗口。长输入也可能耗掉 TPM 余量。按 Groq 约 4,000 Tokens/次估算，备用每天约能承担 50 次，具体受 8,000 TPM 和实际内容长度限制。高负载和极端场景中超出两家的工作会等待队列恢复，采集持续进行，复杂任务不会改用未经同等质量验证的轻量模型。

### 验证边界

开发与回归使用隔离的 PostgreSQL 17 和本地 HTTP 测试桩。TypeScript 类型检查、迁移历史与在线安全检查和前端构建通过。主测试套件 1,272 通过、1 按英文版配置跳过，独立套件 322 通过，浏览器及前端 80 通过，隔离站点冒烟 35 项通过。Groq 官方模型列表返回了 GPT-OSS 120B 和 20B。一次真实 120B 请求处理两条虚构新闻，验证了 JSON Schema、两条中文标题和摘要、ID 映射、原文数字与条件、回执及 usage。该请求用量为 265 输入、219 完成 Tokens，完成量中有 27 推理 Tokens。当前环境没有 Gemini Key，两个 Gemini 模型的账户可用性、真实结构化输出与中文编辑质量仍待验收。启用前可用已标注的 SelectBench 内容比较召回与两次评分。
