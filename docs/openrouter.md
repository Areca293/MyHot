# OpenRouter ERNIE 免费路线

## 当前状态

后端已注册 `openrouter-ernie-free`。本地在 `.env` 的 `OPENROUTER_API_KEY` 填写密钥，地址和模型 ID 由适配器提供。请直接编辑服务器上的文件，避免在聊天、命令参数或 Git 中传递密钥。既有 Docker 部署需要重新构建、重建 Worker，才能读取新的后端代码和环境变量。

设置 `AI_ROUTING_ENABLED=true`、`OPENROUTER_ENABLED=true` 和 `AI_PRIMARY_PROVIDER=openrouter`。完成下文的工作区检查后设置 `OPENROUTER_WORKSPACE_CONFIRMED=true`，Worker 会在模型调用已启用时使用配置的 Key。

OpenRouter 说明官方免费目录内的模型推理用量不计费，Baidu 免费端点的输入和输出均为零。目录和端点省略了可选的 `pricing.request`，路由文档说明固定请求费适用于部分供应商。只对这一条精确固定的免费路线接受该字段缺省，出现任何已列出的非零费用都会封锁请求。端点公布 1,024,000 总上下文与 921,600 最大输出 Tokens。`provider.max_price` 使用小于等于上限的过滤规则，`prompt` 和 `completion` 以美元／百万 Tokens 计，`request` 以美元／次计。发送时保留三项数值零。 [官方免费模型目录](https://openrouter.ai/collections/free-models) · [Baidu 免费端点](https://openrouter.ai/api/v1/models/baidu/ernie-5.5-flash-preview:free/endpoints) · [价格过滤](https://openrouter.ai/docs/guides/routing/provider-selection#max-price)

端点元数据公布了 `temperature`、`max_tokens`、`reasoning`、`response_format`、结构化输出与工具调用。适配器使用 JSON Schema 和本地 Zod 校验，纯文本翻译仍使用原有解析校验。Baidu 实际接受各个站点 Schema 的情况、中英文翻译、摘要事实、分类标签、归组以及多项批次完整性需要在安全条件满足后用真实样本评测。 [结构化输出](https://openrouter.ai/docs/guides/features/structured-outputs) · [Baidu 免费端点](https://openrouter.ai/api/v1/models/baidu/ernie-5.5-flash-preview:free/endpoints)

## 路由与额度

`AI_PRIMARY_PROVIDER=openrouter` 将文本常规任务优先交给 ERNIE，再按 Gemini 3.5 Flash-Lite、Groq、Gemini 3.1 Flash-Lite 尝试。周报和月报优先走 Gemini 3.8 Flash，备选包括 ERNIE 和 Groq。图片仍走支持图片的路线。既有每步骤配置可选择不同的已登记模型。Gemini 和 Groq 仍需要官方 HTTPS 地址、受支持的免费模型 ID 和对应账户的免费档确认。各路可用额度用完时按现有任务队列延期或给出可控错误。 [Gemini 与 Groq 路由](ai-routing.md)

`OPENROUTER_LIMITS` 复用额度 JSON 格式。默认滚动一分钟 18/20、UTC 自然日 990/1,000，计入失败及重试。普通任务达到 800 次后让出额度给周月报和人工任务。周月报的首次尝试可用到日软上限 990，已有手动与瞬时故障重试机制可用软硬限额间的余量。多个 Worker 共享同一个 PostgreSQL 配额、价格缓存和熔断状态。跨部署使用同一账户时应共用这套计数，否则以供应商返回的账户级 429 为准。本地统计无法看到其他应用的请求。连续可重试的已审计失败最多即时重试一次，429 则按 `Retry-After` 和已知重置窗口冷却并选择备用路线。 [免费模型限额](https://openrouter.ai/collections/free-models) · [账户级限流与 UTC 重置](https://openrouter.ai/blog/tutorials/llm-api-rate-limits/)

## 发请求和记账

- 共享缓存最多 300 秒。每次发送前要求模型和固定 Baidu 端点仍存在，输入、输出明确为零，所有列出的费用（含固定请求费）都必须为零。缓存过期又无法刷新、价格不明、模型下架和端点校验失败时拒绝请求。
- 出站仅允许固定模型和文本消息，显式关闭流式传输、推理与供应商回退，保留 `require_parameters:true` 和三项 `max_price:0`。禁止模型列表、预设、插件、联网、文件、图像、音频、服务端工具与缓存配置。模型和端点都从后端固定，OpenRouter 地址或 Key 无法通过旧模型预设或向量客户端使用。
- 发出请求前，同一事务保存额度尝试与待审计状态，同账户每次只有一个未审计的 OpenRouter 请求，可以同时使用其他合格免费供应商。返回后优先使用账户 `usage.cost`，必要时查 `/generation` 的 `total_cost`，按原始十进制精度判断。上游报告的内部成本不进入账户支出汇总。
- 每次尝试保存实际模型、Generation ID、已报告的输入、输出、推理和缓存 Tokens、账户费用、价格核对时间以及审计状态。实际扣费、BYOK、意外模型、拒绝零价格配置或费用无法核实会跨重启停止 OpenRouter，并记录错误日志。定时的旧回执自动放行机制不会放行 OpenRouter。 [用量字段](https://openrouter.ai/docs/cookbook/administration/usage-accounting) · [Generation API](https://openrouter.ai/docs/api/api-reference/generations/get-generation)

## 诊断、暂停与解除

```sh
node --env-file=.env scripts/ai-usage.ts --openrouter-price --openrouter-key
docker compose exec -T worker node scripts/ai-usage.ts --openrouter-price --openrouter-key
```

诊断检查官方价格与 Key 用量，输出模型路线、本地 RPM/RPD、价格缓存状态、UTC 当日和累计已核实账户费用、未核实请求与当前熔断。诊断的 Key 用量包括该 Key 的其他活动。官方免费请求余额仍以供应商侧为准。查看逐次账单用 Dashboard 的 Activity，按专用 Key 和 Generation ID 筛选。 [当前 Key API](https://openrouter.ai/docs/api/api-reference/api-keys/get-current-key) · [Activity](https://openrouter.ai/activity)

紧急暂停时设置 `OPENROUTER_KILL_SWITCH=true`，重新加载所有 Worker 和其他运行模型脚本的进程。Docker 部署用 `docker compose up -d --force-recreate api worker`。进行中的请求会走既有审计流程。解除持久熔断前，核对 Activity 的异常请求与账单，修正触发原因，确保工作区限制生效，然后用诊断里 `billing.attemptId` 执行：

```sh
node --env-file=.env scripts/openrouter-billing.ts reset <attempt-id> --reviewed-openrouter-activity
```

命令重新验证运行配置与实时价格。未知费用的尝试须能从 Generation API 核实模型、账户费用为零且未走 BYOK。没有可核对 Generation ID 时该尝试继续阻止自动调用。已核实的非零费用及策略异常由操作员在查明原因后复位，历史记录保留。

## Dashboard 设置

- 为该站使用专用 Key，并在专用 Workspace 配置 Guardrail，将模型限制到上述完整免费 ID、供应商限制到 Baidu。确认工作区和账户的继承设置均无 BYOK、默认插件或预设。完成配置并核查后才可设 `OPENROUTER_WORKSPACE_CONFIRMED=true`。 [工作区](https://openrouter.ai/docs/guides/features/workspaces/overview) · [Dashboard](https://openrouter.ai/)
- 在 Credits 页面关闭自动充值。OpenRouter 支持 Key 消费限额及每日、每周、每月与不重置模式。零美元限额是否可保留该免费路线的可用性尚未验证。若平台以 402 拒绝，保持关闭并联系 OpenRouter 核实，余额与限额由账户持有人管理。 [Credits](https://openrouter.ai/settings/credits) · [Key 限额](https://openrouter.ai/docs/api/api-reference/api-keys/create-keys) · [限额语义](https://learn.openrouter.ai/courses/first-request/create-an-api-key)

应用层保护依赖第三方按其规则路由和计费。事后审计可以冻结后续使用，已经发生的扣费需要通过供应商处理。2026 年 12 月 5 日，通过完整保护链发送的免费请求到达 OpenRouter 并收到 429，Key 的账户用量保持不变。此结果尚未验证零价上限下的成功推理、结构化输出质量或平台对非零报价的拦截行为。
