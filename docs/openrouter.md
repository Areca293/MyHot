# OpenRouter 免费模型路线

## 当前状态

后端已注册 `openrouter-ernie-free`。本地在 `.env` 的 `OPENROUTER_API_KEY` 填写密钥，地址和模型 ID 由适配器提供。请直接编辑服务器上的文件，避免在聊天、命令参数或 Git 中传递密钥。既有 Docker 部署需要重新构建、重建 Worker，才能读取新的后端代码和环境变量。

设置 `AI_ROUTING_ENABLED=true`和 `OPENROUTER_ENABLED=true`。完成下文的工作区检查后设置 `OPENROUTER_WORKSPACE_CONFIRMED=true`，Worker 会在模型调用已启用时使用配置的 Key。

OpenRouter 的免费目录和端点 API 确认以下模型的输入和输出均为零。对清单内的精确 ID 和固定免费端点，允许省略官方标为可选的 `pricing.request`。只要出现已列出的非零费用，应用就拒绝调用。发送时固定三项 `provider.max_price` 为零，`prompt` 和 `completion` 以美元／百万 Tokens 计，`request` 以美元／次计。 [官方免费模型目录](https://openrouter.ai/collections/free-models) · [价格过滤](https://openrouter.ai/docs/guides/routing/provider-selection#max-price)

| 精确模型 ID | 固定上游 | 上下文／最大输出 Tokens | 结构化输出 |
| --- | --- | --- | --- |
| `baidu/ernie-5.5-flash-preview:free` | Baidu | 1,024,000／921,600 | 原生 JSON Schema 加本地校验 |
| `z-ai/glm-5.3:free` | Decart (`decart/fp4`) | 1,048,576／943,718 | 原生 JSON Schema 加本地校验 |
| `nvidia/nemotron-3.5-super-vl:free` | Nvidia (`nvidia`) | 1,000,000／131,072 | 原生 JSON Schema 加本地校验 |
| `nvidia/nemotron-3.5-lightning:free` | Nvidia (`nvidia/nvfp4`) | 1,000,000／65,536 | 在提示词声明 JSON Schema，本地校验 |
| `nvidia/nemotron-3-ultra-550b-a55b:free` | Nvidia | 1,000,000／65,536 | 在提示词声明 JSON Schema，本地校验 |
| `google/gemma-4-31b-it:free` | Google AI Studio | 262,144／32,768 | 在提示词声明 JSON Schema，本地校验 |
| `google/gemma-4-26b-a4b-it:free` | Google AI Studio | 262,144／32,768 | 在提示词声明 JSON Schema，本地校验 |

备用端点没有公布严格 JSON Schema 能力。后端对三款模型使用相同的业务 Zod 校验，纯文本翻译继续走原有解析流程。 [Baidu 端点](https://openrouter.ai/api/v1/models/baidu/ernie-5.5-flash-preview:free/endpoints) · [Nvidia 端点](https://openrouter.ai/api/v1/models/nvidia/nemotron-3-ultra-550b-a55b:free/endpoints) · [Google AI Studio 端点](https://openrouter.ai/api/v1/models/google/gemma-4-31b-it:free/endpoints)

## 路由与额度

OpenRouter 是 Tier 1 的第二个供应商。可用时先尝试 ERNIE，再试本部署在 `OPENROUTER_FALLBACK_MODELS` 登记的精确备用 ID。保留仅经过费用及输出验证的路线。Tier 1 不足后，Gemini 在第二档，Cloudflare 仅供翻译，Groq 作为最终保底。图片由支持图像的路线处理。 [三档路由](ai-routing.md)

`OPENROUTER_LIMITS` 复用额度 JSON 格式。三个模型和所有 Worker 共享滚动一分钟 18/20、UTC 自然日 990/1,000，计入已送达的失败及重试，排除建连失败，配置只能下调这两个硬限制。普通任务在账户计数达到 `softRpd`（默认 990 次）后让出额度。标记为高优先级的任务可用剩余次数，并受 1,000 次日硬上限约束。多个独立部署若共用账户，应共用 PostgreSQL 配额。本地统计只包含本站请求，供应商的账户级 429 仍具权威性。 [免费模型限额](https://openrouter.ai/collections/free-models) · [账户级限流与 UTC 重置](https://openrouter.ai/blog/tutorials/llm-api-rate-limits/)

### HTTP 429

- `upstream_provider_shared_pool` 只暂停命中的供应商及模型。单模型限流只暂停该模型。前两次尊重 `Retry-After`、重置头或错误元数据中的等待时间。连续第三次上游 429 至少暂停 15 分钟。期满由共享费用审计占位放行一笔探测，失败后冷却递增为 30、60、120 分钟。核实的成功响应恢复该模型与供应商。
- `openrouter_free_tier_daily` 和 `openrouter_free_tier_per_minute` 暂停所有 OpenRouter 模型，直接转 Gemini 或 Groq。无法归类的 429 走短账户级冷却或官方 `Retry-After`，诊断保留来源未知的状态。
- HTTP 使用原生 `fetch`。429 不做内联重试，经过零费用审计的可重试 5xx 沿用最多一次的业务重试。回执保存 `limit_source`、已识别的供应商、限流与重置头和 `raw` 的分类信号。上游原始错误可能回显输入或凭据，因此只在内存中分类。

## 发请求和记账

- 每个模型有独立的共享价格缓存，最多 300 秒。每次发送前要求模型和固定上游仍存在，输入、输出和所有列出的费用均为零。缓存过期又无法刷新、价格不明、模型下架和端点校验失败时拒绝请求。
- 出站仅允许固定模型和文本消息，显式关闭流式传输、推理与供应商回退，保留 `require_parameters:true` 和三项 `max_price:0`。禁止模型列表、预设、插件、联网、文件、图像、音频、服务端工具与缓存配置。模型和端点都从后端固定，OpenRouter 地址或 Key 无法通过旧模型预设或向量客户端使用。
- 发出请求前，同一事务保存额度尝试并占用该账号的并发槽位，`OPENROUTER_MAX_CONCURRENCY` 默认为 2，可设为 1–3。任一请求触发费用或策略违规时，整个账号停用，需人工复核。每笔占位 135 秒后自动过期。调用时仍要求有效的官方零价报价。模型目录或固定上游显示非零价格、缺少必要价格字段，或价格缓存过期又无法刷新时，阻止该路线，按现有顺序尝试其他合格免费路线。
- 同一 Worker 的并行编辑步骤按顺序等待该槽位，最多等待 25 秒。距离本站分钟额度恢复不超过 8 秒时，会释放本地槽位，等到恢复再做一次准入检查。尚不能准入的文章按恢复时间留在优先队列，到期继续处理。多个 Worker 仍共享统一的计费保护和配额。
- 记录响应中的模型、Generation ID、Tokens、账户费用和价格核对时间。费用字段缺失或响应超时时保留为未核实，正常业务无需逐笔查询 `/generation`。超时只为当前模型启动冷却，其他免费路线仍可用。`ops.recover` 每十分钟处理退出 Worker 留下的请求槽位，并在价格验证通过后清理旧版按未知费用设置的停用状态。未知结果回执保留原状态，避免复发原请求。
- 实际扣费、BYOK、意外模型或服务端拒绝零价格配置时仍触发跨重启的计费熔断。上游报告的内部成本不进入账户支出汇总。手动核账时，Generation API 的版本化 `:free` ID 须精确匹配登记版本和固定上游。 [用量字段](https://openrouter.ai/docs/cookbook/administration/usage-accounting) · [Generation API](https://openrouter.ai/docs/api/api-reference/generations/get-generation)

## 诊断、暂停与解除

```sh
node --env-file=.env scripts/ai-usage.ts --openrouter-price --openrouter-key
docker compose exec -T worker node scripts/ai-usage.ts --openrouter-price --openrouter-key
```

诊断检查官方价格与 Key 用量，输出模型路线、最近的 429、各范围冷却、本地 RPM/RPD、价格缓存、已核实账户费用、待核实请求与计费熔断。Key 用量包括该 Key 的其他活动。查看逐次账单用 Dashboard 的 Activity，按专用 Key 和 Generation ID 筛选。 [当前 Key API](https://openrouter.ai/docs/api/api-reference/api-keys/get-current-key) · [Activity](https://openrouter.ai/activity)

紧急暂停时设置 `OPENROUTER_KILL_SWITCH=true`，重新加载所有 Worker 和其他运行模型脚本的进程。Docker 部署用 `docker compose up -d --force-recreate api worker`。进行中的请求会走既有审计流程。解除持久熔断前，核对 Activity 的异常请求与账单，修正触发原因，确保工作区限制生效，然后用诊断里 `billing.attemptId` 执行：

```sh
node --env-file=.env scripts/openrouter-billing.ts reset <attempt-id> --reviewed-openrouter-activity
```

该命令用于人工复位已核实的非零费用或策略异常。它会重新验证运行配置与实时价格，历史记录保留。日常的未知费用由现行免费报价策略处理，故障时可查询 `openRouter.cooldowns` 和未核实请求数。

## Dashboard 设置

在 [OpenRouter Management Keys](https://openrouter.ai/settings/management-keys) 免费创建一把管理密钥，填入后端的 `OPENROUTER_MANAGEMENT_KEY`。后台每十分钟读取一次账户余额，也可以在「模型与评测」手动同步。该密钥只传给 [账户额度接口](https://openrouter.ai/docs/api/api-reference/credits/get-credits)。

未配置管理密钥或账户接口拒绝访问时，后台仍可通过普通 Key 查询其额度。未设单 Key 上限时显示「无单 Key 上限」。账户余额与单 Key 余额各自显示。

- 为该站使用专用 Key，并在专用 Workspace 配置 Guardrail，将模型限制到已启用的完整免费 ID，并允许上表对应的固定上游。确认工作区和账户的继承设置均无 BYOK、默认插件或预设。完成配置并核查后才可设 `OPENROUTER_WORKSPACE_CONFIRMED=true`。 [工作区](https://openrouter.ai/docs/guides/features/workspaces/overview) · [Dashboard](https://openrouter.ai/)
- 在 Credits 页面关闭自动充值。OpenRouter 支持 Key 消费限额及每日、每周、每月与不重置模式。零美元限额是否可保留该免费路线的可用性尚未验证。若平台以 402 拒绝，保持关闭并联系 OpenRouter 核实，余额与限额由账户持有人管理。 [Credits](https://openrouter.ai/settings/credits) · [Key 限额](https://openrouter.ai/docs/api/api-reference/api-keys/create-keys) · [限额语义](https://learn.openrouter.ai/courses/first-request/create-an-api-key)

应用层保护依赖第三方按其规则路由和计费。事后审计可以冻结后续使用，已经发生的扣费需要通过供应商处理。真实成功请求验证了固定免费端点与三项零价限制可以同时使用。拒绝非零报价的行为由本地策略测试覆盖，真实测试只发送免费模型请求。

## 2026 年 12 月 5 日实测

- ERNIE 在受控请求中返回合法结构化响应，实际费用为 `$0`。生产评分请求也捕获到 Baidu 的 `upstream_provider_shared_pool`，`raw` 指向上游暂时限流。本次 429 没有 `retry_after_seconds`、`Retry-After` 或额度重置头。
- Nemotron 通过三篇双语合成稿件的事实、分类、标签及批量完整性检查，返回的实际模型 ID 精确匹配，账户费用为 `$0`。常驻 Worker 的实际筛选和评分任务已成功走这条备用路线。
- Gemma 的端点价格已核验。Google AI Studio 共享池连续返回 429，触发 15 分钟冷却。取得有效输出并通过质量检查后才加入自动回退。
- 本地回执 `5385` 的 ERNIE 请求在 120 秒后超时，逐笔费用仍未核实。现行策略在重新验证免费报价后可恢复新请求，并保持该笔历史账务状态。

## 付费兜底通道（Tier 4）

当全部免费路线（Tier 1–3）均已耗尽、冷却、容量不足或不可用时，可按需启用独立的 OpenRouter 低价付费兜底通道（角色 `openrouter-paid`，服务 `openrouter_paid`）。

- **与免费通道彻底隔离**：
  - 默认关闭（`OPENROUTER_PAID_ENABLED=false`），紧急停止用 `OPENROUTER_PAID_KILL_SWITCH=true`。
  - 使用独立密钥 `OPENROUTER_PAID_API_KEY`，离线配置校验与运行时均禁止与免费通道的 `OPENROUTER_API_KEY` 相同。
  - 独立记录为 `service='openrouter_paid'`，其正常扣费、限流与熔断均不会触发或干扰免费 OpenRouter 的 `$0` 账单熔断（`model.openrouter.billing`）。
  - 严格仅作 Tier 4 溢出兜底，禁止通过 `SCORE_MODEL` 等步骤环境变量或后台手动切换设为步骤首选，且不处理 `judge_feedback`。
- **防高价漂移与硬预算熔断**：
  - 默认模型为 `qwen/qwen4-35b-a3b`（通过 `OPENROUTER_PAID_MODEL` 调整，不允许 `:free`、`:online` 或 `openrouter/*` 元路由）。
  - 每次请求强制发送 `provider.max_price`（`OPENROUTER_PAID_MAX_PROMPT_PRICE` 默认 `0.5`、 `OPENROUTER_PAID_MAX_COMPLETION_PRICE` 默认 `2.0`、 `OPENROUTER_PAID_MAX_REQUEST_PRICE` 默认 `0`）与 `reasoning: { enabled: false }`（可用 `OPENROUTER_PAID_REASONING_ENABLED` 调整）；可选通过 `OPENROUTER_PAID_PROVIDERS` 限定上游供应商（`provider.only` + `allow_fallbacks: false`）。
  - 每次请求前在 `paidRequest` 事务锁内按 `max_price` 预估最大可能费用并核验 UTC 自然日（`OPENROUTER_PAID_DAILY_USD_LIMIT`，默认 `$0.50`）与 UTC 自然月（`OPENROUTER_PAID_MONTHLY_USD_LIMIT`，默认 `$5.00`）硬上限，同时受 `OPENROUTER_PAID_LIMITS`（RPM / RPD）约束；超限立即抛出 `BudgetExceededError` 延期，不发出付费请求。
  - 上游返回正常费用时记录 `currency='USD'`、`cost_basis='actual'`；若响应缺少费用字段、费用异常或传输中断结果未知，按 `max_price` 保守估算并计入已用预算（`cost_basis='estimated'`），绝不无上限放行。
  - 通过 `OPENROUTER_PAID_STRUCTURED_OUTPUTS`（默认 `true`，`false` 降级为提示词 JSON Schema + 本地 Zod 校验）和 `OPENROUTER_PAID_VISION`（默认 `false`）声明能力匹配。
- **监控与校验**：
  - `node --env-file=.env scripts/ai-usage.ts --check-config` 离线校验所有 `OPENROUTER_PAID_*` 配置及 Key 隔离。
  - `node --env-file=.env scripts/ai-usage.ts` 与后台「模型与用量」页面展示 Tier 4 状态、当日/本月已花金额与预算上限、在途预留及触发回退次数明细。
