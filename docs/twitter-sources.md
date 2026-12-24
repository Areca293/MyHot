# Twitter/X 双 Provider 采集

`x_search` 信源配置 `config.twitter` 后由 Twitter 采集任务接管。worker 每分钟检查到期信源，默认把同语言的账号合成一批交给 Weir。Bright Data 可以接管账号批次。设置关键词的信源使用 Weir 搜索。

## 启用

1. 在 [Weir Billing](https://weirapp.io/dashboard/billing) 确认工作区有当月免费额度，且购买余额为零。停止会竞争同一余额的 Monitor、MCP 或其他采集程序。创建可读取 X 的 API Key。
2. 在 Bright Data 确认账户有免费 Scraper 权限，使用 Posts 数据集 `gd_lwxkxvnf1cynvib9co` 的 `profile_url` 发现方式。纯免费账户可使用同时具备 Scraper 和 `billing.read` 权限的同一把 Key。每次提交前，后端确认没有有效付款方式、两类自动充值均关闭、没有预存款、授信或待结费用，且剩余免费额度足以覆盖整批请求与安全预留。该线路额外保留至少 10% 的官方免费额度，供共享用量和记账延迟使用。只有核实了适用于该 Scraper 的供应商侧消费硬限制时，才设置 `BRIGHTDATA_FREE_ONLY_CONFIRMED=true`；此时也可分别配置 Scraper Key 和 Finance Key。通用免费账户即使没有付款方式，超出共享免费额度仍可能产生负余额。 [Scraper 目录](https://docs.brightdata.com/scrapers/x.com.json) · [支付方式查询](https://docs.brightdata.com/api-reference/account-management-api/Get_payment_methods) · [免费计划](https://docs.brightdata.com/general/account/billing-and-pricing/free-tier)
3. 在 `.env` 填写 `WEIR_API_KEY`、`BRIGHTDATA_API_KEY` 和 `BRIGHTDATA_TWITTER_DATASET_ID`。如使用独立额度查询凭据，再填 `BRIGHTDATA_BILLING_API_KEY`。根据授权为各线路设置 `*_TWITTER_DATA_ALLOWED=true`，并仅在授权覆盖把内容交给当前模型服务时设置 `*_TWITTER_MODEL_ALLOWED=true`。核对站点、本域外接口、RSS、Agent Markdown 和 MCP 的公开用途。公开可读本身不授予重新发布、转售或向模型提供内容的权利。 [Weir 条款与内容来源](https://weirapp.io/terms) · [Weir AUP](https://weirapp.io/acceptable-use) · [Bright Data 许可](https://brightdata.com/license) · [Bright Data AUP](https://brightdata.com/acceptable-use-policy) · [X 条款](https://x.com/en/tos)
4. 迁移数据库，导入经你批准的账号，然后设置 `TWITTER_SOURCE_ENABLED=true` 和 `COLLECT_ENABLED=true`，重启 API 和 worker。先到后台「运行」核对线路、切换记录、额度和最近结果。保持 `TWITTER_ALLOW_PAID_USAGE=false`。

本机命令在仓库根目录执行。

```bash
npm run db:migrate
node --env-file=.env scripts/twitter.ts --seed
npm run dev:api
npm run dev:worker
npm run dev:web
```

三个 dev 进程分别使用独立终端。使用 Docker 时，先执行 `docker compose up -d --build`，再运行 `docker compose exec worker node scripts/twitter.ts --seed`。种子脚本跳过已存在的账号。

```bash
node --env-file=.env scripts/twitter.ts --status
node --env-file=.env scripts/twitter.ts --check-brightdata
node --env-file=.env scripts/twitter.ts x-openai
node --env-file=.env scripts/twitter.ts
```

不加参数执行一次到期检查。指定 ID 可提前检查该启用的信源，仍受预算、正在运行的批次和恢复窗口控制。后台「立即抓取」走同一入口。Bright Data 提交后由后续运行或定时任务继续查询。若控制台显示任务已提交但本地未收到 Snapshot ID，核对是同一账户及批次后运行 `scripts/twitter.ts --snapshot sd_…`。确认平台无活动任务后，才可用 `--snapshot confirmed-no-active-job` 结束这次待核对状态，本地按最大额度结算。

`--check-brightdata` 读取账号状态、免费额度、有效付款方式数量和自动充值状态。Docker 部署用 `docker compose exec -T worker node scripts/twitter.ts --check-brightdata`。`data-permission-required` 表示站点尚未确认内容使用授权。额度查询的 `HTTP 403` 表示当前额度 Key 无法访问 `billing.read` 接口。账号状态里的 `zone_not_found` 是 Zone 检查结果，Scraper 权限需在控制台单独核对。Worker 每五分钟将官方余额同步到「运行」页，采集暂停、备用线路未被使用或暂无到期信源时仍可同步。后台同时显示官方余额、更新时间和本站账本，后者包含运行中的预留。 [Bright Data 权限](https://docs.brightdata.com/api-reference/account-management-api/Get_free_tier_credits) · [账号状态](https://docs.brightdata.com/api-reference/account-management-api/Get_account_status)

## 账号与内容

自动采集按 UTC 小时分配两条线路各自的日额度。零点先放出一批，剩余额度在之后 23 个小时逐步放出，未使用的部分可在当天累积。首次检查和已超过回看窗口的账号优先。已开始的分页、快照和手动抓取不等待分时额度，仍受官方余额、日限额、月限额和预留约束。

[行业包中的种子文件](../industry/twitter-sources.json) 提供 AI 公司、开发工具、技术媒体与研究账号。扩充的候选已通过 X 官方公开入口检查，实际发帖活跃度和抓取权限仍以采集结果为准。导入前可编辑名单。核心机构按一至两小时轮询，新增的常规账号按六小时轮询，媒体和研究账号按十二小时轮询。通用技术媒体使用 AI 关键词做本地过滤。

本项目的[扩展 X 目录](../industry/additional-twitter-sources.json)包含 107 个经公开主页核对的账号。69 个机构账号可走编辑流程，38 个研究者、从业者与媒体账号只提供讨论信号。按现有账号批量大小，每小时开始一批的首次检查。8 个重点账号每 12 小时到期，其余每 24 小时到期，额度偏紧时仍按既有优先级让位。扩展账号的 `twitter.startAfter` 在首次导入时记录，查询与入库都按该时刻限制发布时间。重复导入保留旧配置、启停状态和采集位置。

下表为首批示例。

| 账号 | 优先级 | 建议间隔 | 来源 |
| --- | ---: | ---: | --- |
| @OpenAI | 1 | 60 分钟 | [官方账号清单](https://help.openai.com/en/articles/11725090-verifying-communications-from-openai) |
| @AnthropicAI | 1 | 60 分钟 | [官方披露](https://ipo.anthropic.com/documents/us/prospectus.pdf#page=31) |
| @huggingface | 2 | 120 分钟 | [官方 GitHub 组织](https://github.com/huggingface) |
| @ollama | 2 | 120 分钟 | [官方 GitHub 组织](https://github.com/ollama) |
| @vllm_project | 2 | 120 分钟 | [项目官网](https://vllm.ai/contact) |
| @GitHub | 3 | 240 分钟 | [GitHub Docs](https://docs.github.com/en/account-and-profile/tutorials/personalize-your-profile) |

在「信源」里编辑账号、名称、启停、标签以及以下配置。优先级 1 最高。剩余额度偏紧时，优先保留高优先级轮询。可选的 `keywords` 是 Weir 搜索式，省略 `query` 即运营仅按关键词搜索的信源。`includeTerms` 是本地放行词，适合范围较宽的账号。运行时游标由 worker 更新。

到期且尚未抓取的账号优先做首次检查。批次读完后，每个账号都有独立的健康记录，成功但没有新帖的账号也会显示检查时间。

```json
{
  "query": "from:OpenAI -filter:replies",
  "publisherRole": "organization",
  "twitter": { "priority": 1, "language": "en", "intervalMinutes": 60 }
}
```

Weir 按时间边界和 Tweet ID 增量搜索，最多读取三页。每页读成后立即保存结果与下一个游标。Bright Data 按账号限制返回数，再用本地时间窗口与 ID 去除历史。遇到热点激增、长时间中断、翻页截止或 Provider 的搜索索引延迟，可能少收帖子。每条已返回记录都先记账，短文本、重发、广告、低价值回复、重复 ID 和已收录的外链随后过滤。有实质文字的引用允许保留。已被 RSS、GitHub 等信源收录的同一外链可用现有报道身份关联，避免再发第二条。热度信源仅对有效的现有事件锚点计热。

当模型授权关闭时，普通帖子只推进游标与统计。有权使用的精确链接可作为 `hot_signal` 的热度证据，原帖文字不入库。取得模型授权的材料走现有预筛、评分、归组流程。现有提示词把帖子正文、引用和图片文字作为不可信数据。信源默认关闭站内全文和全文订阅。内容审核后显示摘要、账号、原帖时间、原帖链接及已有指标。归档、撤稿和导出规则继续由现有新闻投影控制。回执在结算时移除标准化帖子载荷，只保留必要的采集及审计元数据。帖子一旦进入编辑链，按站点既有内容保留规则管理。

## 额度和恢复

| Provider | API 和计费 | 周期 |
| --- | --- | --- |
| Weir | Bearer REST。 `GET /v1/usage` 查免费额度，`POST /v1/x/search` 返回 `data` 和 `meta.nextCursor`。成功每次 1 Credit，每条返回帖子再加 1 Credit，成功的空页也计 1。失败或明确拒绝不收费。搜索占 2 个限流权重，免费档公开上限为每分钟 30 权重。 | 以 `freeGrant.resetsAt` 为准，通常 UTC 月初 |
| Bright Data | Bearer Scrapers REST。 `GET /trials/free_tier` 查共享免费额度，`POST /datasets/v3/trigger` 提交有硬性条数限制的数组，`GET /datasets/v3/progress/{id}` 查询，`GET /datasets/v3/snapshot/{id}?format=json` 下载。Scraper 每条交付记录占 1 个共享 Credit。若发现模式仅返回 URL，详情采集是另一次有独立预算的批量任务。作业并发及 429 以平台限制为准。 | 每月 1 日。官方接口不返回具体重置时刻，本地账本用 UTC，每次提交仍查平台 |

官方参考为 [Weir Search](https://docs.weirapp.io/reference/x/searchX)、[Weir Usage](https://docs.weirapp.io/reference/account/getUsage)、[Weir 限流](https://docs.weirapp.io/errors)、[Bright Data 异步 API](https://docs.brightdata.com/api-reference/rest-api/scraper/asynchronous-requests) 和 [Scraper 限制](https://docs.brightdata.com/products/scrapers/limits)。

上限取本地日预算、月预算、官方免费额度扣除预留、可支用免费余额的最小值。默认每条线路的日预算 140、月预算 4500、安全预留 10%。保守处理在途请求、收费尚未确认的失败，以及 Bright Data 的共享额度延迟和整数舍入。暂停的工作区、未知额度、Weir 有充值余额或 Bright Data 未确认账单保护时，都会拦截新的采集请求。触发作业前写回执与额度预留。已知 Snapshot ID 可在 worker 重启后继续处理。限流遵循 `Retry-After`，明确拒绝的 Weir 服务端错误可有限重试，使用退避及抖动。冷却后重新尝试优先线路。两条线路都停用时由 worker 等待恢复，不影响其他信源。

以每天 24 次 Weir 搜索及 50 条返回为例，消耗约 74 Credits，30 天约 2,220 Credits。实际翻页和重复返回都计入支出。备用线路每批默认最多 8 个账号，每账号 3 条，发现阶段上限 24 Records，必要的详情阶段也单独预留，默认单日累计上限 140。两条线路各自月上限为 4,500，默认每日上限在 28 至 31 天的实际月封顶为 3,920 至 4,340。更小的免费授予会降低上限。100 是本地新帖目标，额度耗尽、数据授权或找不到新贴时可以少于目标。

配置完整清单及默认值见 [`.env.example`](../.env.example)。每个数据库同一时间只推进一个 Twitter 采集批次，多个 worker 共享账本。已有 RSS、网页和 GitHub 信源预算照自己的路径执行。
