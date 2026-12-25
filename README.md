**简体中文** · [English](README.en.md)

# MyHOT

![深色背景上的 MyHOT 字标和青色折线](assets/readme/cover.svg)

MyHOT 是一个双语的 AI 与计算机技术资讯站，追踪模型、软件、开源项目和 Agent Skills 的新进展。用精选了解值得关注的发布，用热点榜查看讨论集中的事件，再沿着事件时间线查阅各家报道和原文。

[英文站 · myhot.xyz](https://myhot.xyz/) · [中文站 · myhot.xyz/zh](https://myhot.xyz/zh)

[精选规则](#精选怎么选) · [热度算法](#热点怎么算) · [本地运行](#本地运行)

英文版使用根路径，中文版使用 `/zh`。桌面侧栏的「更多」和手机底栏的「我的」都有语言切换。旧 `/en` 路径永久重定向到对应英文页面。

## 为什么做 MyHOT

AI 工具更新很快，接下来该学什么也需要重新判断。MyHOT 每天整理 AI 和计算机领域的新进展，帮助读者了解这些工具在实际任务中已经能做什么、哪些环节仍需要人的判断和验证。看清这些变化，更容易决定哪些技术值得动手试，哪些能力值得长期积累。

## 阅读与接入

### 读者

- **精选与全部动态。** 首页展示精选。全部动态可以浏览和搜索更多公开条目。两份资讯流均支持按分类筛选。[全部动态](https://myhot.xyz/zh/all) · [All news](https://myhot.xyz/all)
- **热点与事件。** 从热点榜或事件归档进详情，看综述、进展、报道时间线和原文。[热点榜](https://myhot.xyz/zh/hot) · [Trending](https://myhot.xyz/hot) · [事件归档](https://myhot.xyz/zh/stories) · [Stories](https://myhot.xyz/stories)
- **日报、周报、月报。** 日报按事件整理过去一天的要闻，周报和月报从日报汇编。默认分别在每天 08:00、周一 10:00、每月 1 日 10:30 出刊，均为北京时间。[日报](https://myhot.xyz/zh/daily) · [Daily](https://myhot.xyz/daily) · [周报](https://myhot.xyz/zh/weekly) · [Weekly](https://myhot.xyz/weekly) · [月报](https://myhot.xyz/zh/monthly) · [Monthly](https://myhot.xyz/monthly)
- **主题。** 按公司与模型、技术方向或内容形态追踪动态。[主题](https://myhot.xyz/zh/topics) · [Topics](https://myhot.xyz/topics)

[![MyHOT 英文日报的报头、刊期和报道时间范围](assets/readme/daily.webp)](https://myhot.xyz/daily/2026-12-25)

### 开发者

- **读公开数据。** `/api/v1/` 提供条目、搜索、热点、事件报道和刊物。读者接口默认英文，传 `lang=zh` 获取中文。公开热点接口提供名次，网页还会显示热度指数。[条目示例](https://myhot.xyz/api/v1/items?limit=1) · [OpenAPI](https://myhot.xyz/openapi-v1.json)
- **运行自己的站点。** 用仓库中的信源、提示词和门槛启动，也可以换成自己的目录和标准。管理员可在本地 `/admin` 管理信源、试抓、检查稿件和配置模型。采集与模型任务分别由 `COLLECT_ENABLED` 和 `MODEL_CALLS_ENABLED` 控制。[信源配置](docs/sources.md) · [行业定制](docs/customize.md)

### Agent 与订阅

- **MCP。** 连接 `https://myhot.xyz/api/mcp`，使用匿名、只读的 Streamable HTTP。七个工具覆盖最新动态、搜索、热点、事件详情和三种刊物。工具参数 `lang` 默认 `en`，设为 `zh` 读取中文版。
- **Agent Markdown。** 从 `/api/v1/agent` 进入可直接读取的 Markdown 接口。[中文入口](https://myhot.xyz/api/v1/agent?lang=zh) · [英文入口](https://myhot.xyz/api/v1/agent)
- **RSS。** 可订阅精选、全部动态、各分类和三种刊物。全文订阅按信源授权和正文可用性提供内容。中文订阅在对应英文路径前加 `/zh`。[中文精选 RSS](https://myhot.xyz/zh/feed.xml) · [英文精选 RSS](https://myhot.xyz/feed.xml)

这些读取入口随站点提供。完整订阅地址和客户端接入方式见 [Agent 接入说明](https://myhot.xyz/zh/agent)、[英文接入说明](https://myhot.xyz/agent)、[中文 llms.txt](https://myhot.xyz/zh/llms.txt) 和 [英文 llms.txt](https://myhot.xyz/llms.txt)。

## 一条新闻如何发布

![采集与去重，经过预筛、评分和必要的复评，再提取事实、写稿、归组和去重，最后生成榜单与刊物并对外发布](assets/readme/pipeline.svg)

1. **采集与去重。** Worker 读取 RSS、网页列表、JSON 信源等。系统用规范化网址或平台条目 ID 识别同一资料，用内容指纹识别已处理过的版本。普通文章只有标题时会等待材料。可靠的原始发布时间是公开展示的条件之一。[信源规则](docs/sources.md#规则旧文不刷屏)
2. **预筛、评分、写作。** 相关性预筛拦下明确无关的内容。其余资料按资格打分和复评，同时提取分类、标签和事实。根据处理结果写标题、摘要和精选推荐理由。
3. **事件归组。** 同一次发生的多篇报道归到同一条新闻，后续发生的事实挂到同一事件。归组使用标题、摘要、名称、版本和时间等证据，配置向量服务时也用向量召回，规则难以确定的关系交给模型判断。[事件归组](docs/grouping.md)
4. **计算与发布。** 编辑报道提供事件证据，关联上的讨论信号增加热度。Worker 计算榜单和小时样本，并按期编排刊物。日报依据规则生成，周报和月报的条目从日报汇总，模型可补写总述和栏目导读。网页、RSS、API 与 MCP 共用发布读取层。

## 精选怎么选

**先看相关性，再看分数。** 预筛的 `BLOCK` 会拦下材料，`PASS` 和 `UNKNOWN` 继续处理。评分提示词要求模型在实质份量、信息增量、证据强度、读者相关度、可用性五个维度各给 0–10 的整数分，再按内容类型加权求和，得到 0–100 分。[预筛提示词](industry/prompts/prefilter.md) · [评分维度与权重](industry/prompts/selection-score.md)

| 信源分级 | 基础门槛 |
| --- | ---: |
| `T1` 官方一手 | 60 |
| `T1_5` 官方账号与准官方创作者 | 65 |
| `T2` 媒体与个人 | 76 |

信源类别只会抬高门槛。生态与基础设施最低 **70**，评测榜单最低 **76**。设有门槛的分级才参与精选评分。首评离实际门槛 **12 分以内（含 12）**时做一次独立复评，以两次平均分判断，页面分数向下取整。其余情况直接用首评。达到门槛后成为精选候选。[门槛配置](industry/selection.ts) · [评分实现](packages/backend/src/editorial/analyze.ts)

**候选还要过归组和新增信息检查。** 同一次发生的报道可以折叠成一个阅读组，RSS 和公开 API 由一篇代表稿出面，优先使用官方一手报道。另写一篇但只复述已经覆盖的消息时，它仍可留在全部动态。身份或新增信息尚未确认的候选等待归组结果。[精选去重实现](packages/backend/src/events/selection-value.ts) · [精选与校准](docs/selection.md)

**虚构示例。** 杉叶数据库官方博客发布 2.0 并附上增量备份的使用文档。预筛通过，信源是 `T1` 且属于基础设施，实际门槛为 70。按软件发布权重，五维首评分 7、7、9、5、7 加权后是 68，触发复评。若第二次给 74，平均 71 分。归组确认这是一次有新增信息的发布，精选也还未覆盖，于是原文入选。之后报道同一次发布的合格稿件可以折叠到同一组。

## 热点怎么算

**热度按事件和独立参与者计算。** 可识别的社区作者按平台和账号去重。其他渠道按信号组、机构归属或信源合并计数。每位参与者在最近 **48 小时**内只贡献一次，取窗内时间最新的一条证据。证据时间优先使用原始发布时间。同一参与者兼有编辑报道和直接讨论时按编辑来源计权。隔离信源和已撤回的证据均剔除。

设证据距计算时刻 `h` 小时，衰减系数 `d = 0.5^(h / 24)`，即每 **24 小时**减半。

| 参与方式 | 原始热度贡献 |
| --- | --- |
| 编辑来源（官方报道、媒体文章等） | 每位参与者 `2.5 × d` |
| 直接讨论信号（例如匹配到事件的 X 账号） | 每位参与者 `1.0 × d` |
| 社区讨论（如 Hacker News、Lobsters） | 社区作者共用一个对数项。设 `S` 为这些作者的 `d` 之和，贡献为 `3 × ln(1 + 0.20 × S)`。来自 2 个社区时乘 1.10，来自 3 个或更多时乘 1.20。 |

**榜单指数。** 原始热度是三类贡献之和，放大 10 倍并四舍五入到 1 位小数，榜单和详情页的抬头数字以整数显示。榜单按原始热度排序，最多 10 个事件，每个至少有 **2 位独立参与者**，其中至少一位为编辑来源，并且有可公开列出的报道。Worker 每 5 分钟检查榜单，并按小时记录热度样本。[热度计算与排行](packages/backend/src/events/hot.ts) · [定时任务](apps/worker/src/schedules.ts)

**涨跌。** 用同一算法重算当前和 **6 小时前**的指数。参与者只要有一个来源采集滞后，或在早期窗口开始后才接入，就不参与这次比较。前值为正时按 `(当前 − 前值) / 前值` 求变化，超过 +10% 或低于 −10% 显示涨跌，其余显示持平。早期全量指数为零时显示「新上榜」，有早期热度但缺少可比基数时显示「暂不比较」。

榜单还会用「新」标记首报距今不足 6 小时的事件。若当前窗口中至少 3 位参与者是在近 6 小时内首次出现，且占参与者总数至少一半，则标「爆」。未达到「爆」且可比涨幅超过 15% 时标「发酵中」。

**榜单小图。** 优先画最近 24 小时的完整样本。相关来源采集滞后时，小时样本可能标为不完整。采集追上后可回算近期样本。完整样本少于 2 个时，可用已有记录画虚线。至少有 2 个样本才画线，没有记录的小时留白。[榜单样本读取](packages/backend/src/publication/stories.ts)

**详情页的「当前热度」与热点榜同源。** 上榜事件的名次和当前热度来自同一份已发布榜单。曲线最长回看 7 天，只用完整小时，以同一批已持续追踪的参与者重算。缺小时断线，少于 3 个样本时提示数据仍在积累。峰值和 24 小时变化也用小时样本，最新点可能与当前读数不同。24 小时变化需要恰好早 24 小时的正值样本，否则显示「–」。未上榜但有可绘制曲线的事件显示「最新样本」。[事件曲线](apps/web/app/features/story/HeatChart.tsx)

[![MyHOT 公开事件页的热度面板，含当前热度、历史峰值、24 小时变化和样本缺口](assets/readme/story-heat.webp)](https://myhot.xyz/story/27492c37-0451-4b6e-bea8-e922bb5756f3#event-heat)

## MyHOT 的改动

- **英文首发、中文后台补稿。** Worker 直接根据原始材料写英文。英文稿就绪后可发布，中文随后独立补齐。中英文共用稿件身份和事件归属。[双语发布实现](packages/backend/src/publication/reader-copy.ts)
- **拓展计算机技术阅读。** 软件发布、可安装技能和漏洞公告有独立主分类，资讯流可跨分类筛选，主题页可按公司、方向或内容形态追踪。[分类配置](industry/taxonomy.ts) · [主题目录](industry/topics.json)
- **接入独立社区讨论。** Hacker News、Lobsters、Lemmy、V2EX、Bluesky 和 Mastodon 可作为热度信号接入。相关讨论可关联到已有事件，精确匹配路径无需模型。[社区信源配置](docs/sources.md#社区讨论与公共平台-api)
- **可选采集与模型路线。** X 采集默认关闭。接入时需导入账号、配置获准的 Weir 或 Bright Data，并设置 `TWITTER_SOURCE_ENABLED=true`。设置 `AI_ROUTING_ENABLED=true` 并配置供应商后，可按档位选择 OpenRouter、Gemini、Groq 的免费路线，也可为翻译接入 Cloudflare。各路线沿用用量回执和额度保护。[X 采集](docs/twitter-sources.md) · [模型路由](docs/ai-routing.md)

## 仓库结构

| 目录 | 职责 |
| --- | --- |
| [`apps/web/`](apps/web/) | React Router 服务端渲染，提供读者和管理页面，通过 HTTP 访问 API。 |
| [`apps/api/`](apps/api/) | Fastify，提供网页数据、RSS、公开 API、MCP 和管理员接口。Compose 另起媒体进程处理图片与分享图。 |
| [`apps/worker/`](apps/worker/) | 通过 pg-boss 执行采集、模型、归组、热度和出刊任务。 |
| `packages/` | [`backend/`](packages/backend/) 存放后端业务和统一发布读取层，[`contracts/`](packages/contracts/) 定义跨进程共用的类型和接口约定。 |
| `database/` | [`migrations/`](database/migrations/) 管理 PostgreSQL 表结构。数据库存放原始材料、事件、刊物、发布结果及任务状态。 |
| [`industry/`](industry/) | 行业分类、信源、提示词与门槛。 |
| [`site/`](site/) | 站点品牌、文案、出刊时间和各步骤模型配置。 |
| [`modules/`](modules/) | 站点扩展插口。当前分支未注册额外站点模块。 |
| [`scripts/`](scripts/) | 初始化、信源导入、迁移、评测和验收脚本。 |

## 本地运行

确保安装了带 Compose 的 Docker 和 Node.js **24.22.1 或更新版本**。在当前仓库根目录生成本地配置。

```bash
node scripts/init-env.ts
```

`.env` 生成后，在其中填写 `LLM_API_KEY`，默认配置使用 DeepSeek。换用其他 OpenAI 兼容接口时，按示例调整 `LLM_BASE_URL`、`LLM_MODEL` 和供应商参数。只试界面时，可把 `COLLECT_ENABLED` 与 `MODEL_CALLS_ENABLED` 都设为 `false`。已有 `.env` 时直接检查现有配置。[配置示例](.env.example)

```bash
docker compose up -d --build
```

Compose 会启动 PostgreSQL 17，应用迁移并导入示范信源。打开 [本地首页](http://localhost:3000) 或 [中文首页](http://localhost:3000/zh)。本地后台使用生成的 `ADMIN_PASSWORD` 登录。产生新内容需要启用采集和模型任务，并具备可用的信源与模型配置。站内与 RSS 的全文发布受 `site_fulltext` 和 `syndicate_fulltext` 等信源权限控制。

| 文档 | 内容 |
| --- | --- |
| [部署](docs/deploy.md) | 不用 Docker 的启动方式、域名与 HTTPS、升级、备份。 |
| [信源配置](docs/sources.md) | 信源类型、采集方式、编辑与热度信号角色、全文授权、外部推送。外部推送需配置 `INGEST_TOKEN` 并启用采集。 |
| [精选与校准](docs/selection.md) · [事件归组](docs/grouping.md) | 如何调整精选规则、用标注样本评测，并核对归组关系。 |
| [架构与测试](docs/architecture.md) · [OpenAPI](https://myhot.xyz/openapi-v1.json) | 进程分工、公用读取层、测试命令与公开接口规范。 |

## 上游致谢与许可

MyHOT 在 AIHOT 的基础上发展。感谢数字生命卡兹克提供采集、精选、归组、出刊和发布的基础框架。[KKKKhazix/AIHOT](https://github.com/KKKKhazix/AIHOT)

代码采用 MIT 许可证，保留上游版权声明。上游保留 AIHOT 的名称与 Logo 权利。Noto Sans 和 Noto Sans SC 字体使用 SIL Open Font License 1.1，第三方标识和信源内容遵循各自的许可或权利归属。[LICENSE](LICENSE) · [NOTICE](NOTICE)
