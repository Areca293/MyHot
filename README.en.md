<h1 align="center">
  <img src="assets/readme/cover.svg" width="100%" alt="MyHOT">
</h1>

<p align="center">
  <strong>按事件追踪 AI 与计算机技术动态</strong><br>
  AI &amp; computing, story by story
</p>

<!-- Keep the two language sections in sync in both README files. Only their order and default open state differ. -->
<div align="center">

<details name="myhot-language">
<summary><strong>简体中文</strong></summary>
<br>
<div align="left" lang="zh-CN">

MyHOT 是一个中英双语的 AI 与计算机技术资讯站。首页的**精选**帮你找到今天值得读的消息，**热点榜**展示哪些事件引起了多方关注。打开事件页，可以沿时间线从发布公告读到后续实测，随时回到原文核对。

<p align="center">
  <a href="https://myhot.xyz/zh"><strong>访问中文站</strong></a>　·　<a href="https://myhot.xyz/">访问英文站</a>
</p>

## 为什么做 MyHOT

选一门技术深入学习需要时间。学到一半，AI 工具能独立完成的工作可能已经变了。比如，编程助手能在演示里写出一段代码，放到维护多年的项目中，它能否理解已有约束、避免引入回归，又有哪些取舍需要人来做？

MyHOT 每天追踪 AI 和计算机领域的新进展，把发布说明、实际测试和使用反馈放在一起。这些材料能帮读者判断，哪些工具值得现在动手试，哪些能力值得长期积累。

## 从一条消息读懂一件事

假设「杉叶数据库」发布了 2.0，新增增量备份。官方博客在 10:30 给出操作步骤，媒体在 11:00 报道了这次发布。次日，另一支团队公布了恢复测试，指出某种配置下的限制。

<p align="center">
  <img src="assets/readme/story.svg" width="672" alt="虚构案例。官方公告和媒体报道指向同一次 2.0 发布，次日的恢复实测成为同一事件的新进展。">
</p>

**在精选里**，同一次发布的合格报道可以折叠在一起。**在事件页**，发布和实测分成两条进展，报道时间线保留各自的来源、时间和原文链接。**在热点榜上**，同一家媒体反复发稿只算一个参与方。

### 按阅读目的选择入口

下表使用英文站路径。中文站在路径前加 `/zh`，例如 `/zh/hot`。桌面侧栏的「更多」和手机底栏的「我的」都能切换语言。旧的 `/en` 地址会永久重定向到对应英文页面。

| 页面 | 可以做什么 |
| --- | --- |
| 精选<br>`/` | 读标题、摘要和推荐理由，按分类筛选，展开同一组里的其他报道。 |
| 全部动态<br>`/all` | 按关键词和分类查版本或项目。浏览时，已评分的稿件至少要有 40 分，未评分的公开稿也可出现。搜索不受这条分数线限制。 |
| 热点榜<br>`/hot` | 看排名、涨跌和过去 24 小时的走势。点开一条热点，就能看到参与讨论的账号与机构数量。 |
| 事件档案<br>`/stories` | 回看已离开榜单的事件，查阅报道和后续进展。 |
| 主题<br>`/topics` | 按公司与模型、技术方向或内容形态追踪精选。 |
| 收藏<br>`/starred` | 无需登录。收藏保存在当前浏览器。换设备前可导出收藏、已读记录和阅读偏好，再在新设备导入。 |

**想核实一项说法时**，打开事件的「报道时间线」，按「最早在前」查看最初的公告，再按「最新在前」检查后续修正。存在相应报道时，可以筛选「官方一手」或「精选报道」。开头的文字会标为「AI 综述」「事件摘要」或「报道摘要」，便于区分来源。

### 直接读一份简报

刊物按北京时间（UTC+8）编排。**日报**按事件压缩一天的报道，**周报和月报**把多天反复出现的同一件事合并，适合回看一项发布后来有哪些进展。

| 刊物 | 默认出刊时间与内容 |
| --- | --- |
| 日报 `/daily` | 每天 08:00，覆盖此前 24 小时。正文最多 12 条，同一信源最多占 2 条，另有最多 10 条快讯。首条是头条，接下来的 3 条是看点。 |
| 周报 `/weekly` | 每周一 10:00，汇编上一个自然周的日报，最多 20 件事。 |
| 月报 `/monthly` | 每月 1 日 10:30，汇编上一个自然月的日报，最多 30 件事。 |

日报会回看最近 7 期，避免重复刊登旧闻。已经报道过的事件有新进展时，当事方有实质动作或新进展获至少 4 家信源报道，通常能进入正文候选，其余优先放在快讯。若当天只有普通跟进，也会从中编排正文。部分未入选精选、但有多方独立证据的事件也有机会进入日报。

条目由规则选定。周报和月报综合日报中的位置、出现天数、报道范围和评分排序。模型只负责撰写总述和栏目导读，不参与增删条目。栏目至少有 3 件事时才会生成导读。

## MyHOT 的主要改动

- **中英文分开发布。** Worker 从原始材料直接写英文稿，满足发布条件后即可上线。中文标题、摘要和推荐理由随后分批补齐。两种语言共享文章 ID、分数、事件归属和撤稿规则，因此两个首页在同一时刻可能略有差异。
- **扩展计算机技术覆盖。** 在模型、产品、行业、论文、教程和观点之外，新增软件发布、可安装技能和漏洞公告三个主分类。主分类描述具体变化，领域标签说明涉及的技术方向。例如，开源数据库的新版本可以归在「软件」下，同时带有「数据库与数据工程」和「开源生态」两个领域标签。
- **把社区讨论纳入事件。** 可接入 Hacker News、Lobsters、Lemmy、V2EX、Bluesky 和 Mastodon。讨论中的链接与已报道原文精确匹配时，可以直接关联事件，无需模型判断。纯讨论信号只贡献热度。
- **让最新消息优先发布。** 启用多供应商路由后，免费额度不足时可把历史中文补稿、自动正文翻译等任务推迟，让新稿优先处理。

## 一条新闻如何发布

<p align="center">
  <img src="assets/readme/pipeline.svg" width="672" alt="从采集去重、预筛、评分与按需复评，到提取事实、写稿、归组和发布。已发布稿件、热点榜和刊物经同一读取层对外提供。">
</p>

1. **收集材料。** Worker 按各信源设定的频率读取 RSS 或 Atom、网页列表和 JSON 接口。外部脚本也能通过 API 推送材料。规范化网址或平台条目 ID 用来识别同一资料，内容指纹用来判断这个版本是否已处理过。普通文章只有标题时等待补充材料，缺少可信原始发布时间时暂缓公开。
2. **判断相关性。** 预筛只拦截明确无关的 `BLOCK`。`PASS` 和暂时拿不准的 `UNKNOWN` 继续处理。来自合格信源的稿件进入评分，临近门槛的稿件会独立复评。
3. **提取事实，再写稿。** 结构化步骤标出分类、标签、主体、动作、对象、时间、出处和限制条件。评分和结构化的先后可随模型路线变化。写作阶段依据这些材料生成标题和摘要，够分的稿件再写推荐理由。
4. **归组与去重。** 先判断两篇稿件是否报道了同一个事实，再判断不同事实是否属于同一事件的连续进展。名称、版本、时间、标题和摘要都是依据。配置向量服务可扩大候选范围，规则无法确定的关系交给模型判断。综合稿可挂到多个相关事件下。
5. **更新公开内容。** 稿件满足公开条件后进入对应语言的阅读列表。匹配到事件的讨论可为它贡献热度。Worker 定时检查榜单、记录小时样本并编排刊物。网页、RSS、JSON、Agent Markdown 和 MCP 都读已发布的内容，打开页面不会触发模型调用。

## 精选怎么选

精选分数反映一条消息对读者的价值。热点指数反映一个事件近期受到多少独立关注。两者各自计算，一项新技术刚发布，即使还没有媒体跟进，官方公告也可能入选。

### 五个维度，七套权重

评分模型读取标题、原始材料和时间。输入中不包含信源分级、入选线或上次分数。提示词要求模型在内部按以下顺序对每个维度打 **0 到 10 的整数分**，再按内容类型加权求和。每套权重合计 10，总分在 0 到 100 之间。接口只接收最终总分 `attentionScore`。

1. **实质分量**。这项进展改变了什么，影响有多大？
2. **信息增量**。读完能知道哪些原先不知道的事实、结果或方法？
3. **证据强度**。材料能支持多强的结论？公告足以证明产品发布，宣传中的效果还需要验证。
4. **读者相关度**。哪些读者会受影响，或能从中理解一个重要变化？
5. **可用性**。读者能否据此试用、学习、迁移方法或调整选择？

| 评分类型 | 五维权重 |
| --- | :---: |
| 模型发布 | `[3,2,2,2,1]` |
| 产品、软件发布 | `[2,2,1,2,3]` |
| 工具、提示词、可安装技能 | `[1,2,1,2,4]` |
| 论文与技术报告 | `[5,3,1,0,1]` |
| 行业事件与漏洞公告 | `[3,1,2,4,0]` |
| 观点与分析 | `[1,3,1,4,1]` |
| 教程、解读与评测 | `[1,1,1,3,4]` |

例如，论文着重看贡献和新发现，工具更看重能否复用。例行小修补的实质分量通常最多 3 分。标题与正文核心事实明显冲突，或材料残缺到无法辨认对象、动作和阶段时，总分上限为 30。

### 从打分到入选

**先取门槛。** 官方一手来源 `T1` 为 **60** 分，官方账号与准官方创作者 `T1_5` 为 **65** 分，媒体与个人 `T2` 为 **76** 分。生态与基础设施类信源的下限是 **70**，评测榜单类是 **76**。分级和类别取较高值。没有门槛的分级（如 `EXCLUDE_MP`）不参与精选评分。

**再决定是否复评。** 首评与门槛相差 **12 分以内，含 12 分**，再独立打一次分。两次平均分达到门槛即成为候选，页面显示时向下取整。相差超过 12 分就直接用首评决定。以 70 分为例，58 到 82 分都要复评。

**最后检查重复和新增信息。** 报道同一事实的多篇入选稿件在网页上折叠为一个阅读组。精选 RSS、API 和同步接口各给出一篇代表稿。优先选 `T1` 原文，其次是已核实、归属与事件主体一致的机构账号和个人账号，机构在前。优先级相同时，有全文的优先，其次看得分高低，再选更早出现的稿件。单独成稿却只重复已披露事实的内容可留在全部动态。归属或新增价值未确认的候选会等待归组结果。

> **算一遍杉叶数据库的例子**
>
> 官方公告提供了增量备份文档，预筛通过。它来自 `T1` 基础设施信源，门槛为 `max(60, 70) = 70`。
>
> 假设五维首评是 7、7、9、5、7。按软件发布权重，`7×2 + 7×2 + 9×1 + 5×2 + 7×3 = 68`。离门槛差 2 分，触发复评。复评得到 74，平均 `(68 + 74) / 2 = 71`。
>
> 首次公开的备份能力有新增价值，归组确认后公告入选。当天的合格报道可以并入同一组。次日实测披露了恢复限制，带来了新信息，有机会作为另一条进展入选。

## 热点怎么算

### 谁贡献热度

以每个事件为单位，向前看 **48 小时**，只计入窗内有效证据，时间优先取原始发布时间。可识别的社区作者按平台和账号去重。其余渠道依次按信号组、所属机构、信源归并。隔离信源、撤回稿件不计入。

每个参与方只贡献一次，取窗内最新证据的时间。同一参与方既有编辑报道又有直接讨论时采用编辑权重。设证据距今 `h` 小时，衰减系数为 `d = 0.5^(h / 24)`。刚发布时系数为 1，24 小时后为 0.5，满 48 小时退出窗口。

| 参与方式 | 对原始热度的贡献 |
| --- | --- |
| 编辑来源，包括官方公告与媒体报道 | 每个独立参与方 `2.5 × d` |
| 直接讨论，例如匹配到事件的独立 X 账号 | 每个独立参与方 `1.0 × d` |
| 社区讨论 | 把去重后所有社区作者的 `d` 相加得到 `S`。合计贡献为 `3 × ln(1 + 0.20 × S) × B`。来自 1 个社区时 `B = 1`，2 个为 `1.10`，3 个及以上为 `1.20`。 |

社区共用一个对数项，新增一位作者带来的增幅会逐渐变小。三类贡献相加得到原始热度。**榜单指数**是原始热度乘 10，再四舍五入到 1 位小数。榜单和事件详情的主数字显示为整数。

> **继续看这个虚构事件。** 次日，同一家媒体在 09:00 和 10:30 分别发布跟进报道。10:30 计算热度时，官方公告已发布 24 小时，媒体只计最新一篇。此外，一个独立账号和两个来自不同社区的作者刚刚加入讨论，共计 5 个独立参与方。
>
> 编辑贡献 `2.5 × (0.5 + 1) = 3.75`，直接讨论贡献 `1`，社区贡献 `3 × ln(1.4) × 1.10 ≈ 1.11`。原始热度约为 5.86，指数 **58.6**，页面显示 **59**。

### 怎样上榜，怎样看涨跌

至少要有 **2 个独立参与方**，其中至少 1 个为编辑来源，而且有可公开列出的报道。合格事件按原始热度从高到低取前 10 名。同分时优先看最近进展的时间。Worker 每 5 分钟检查一次。只有时间衰减、其他展示信息没有变化时，非空榜单可间隔一小时刷新。

- **趋势**比较当前与 6 小时前两个窗口的指数。若某个参与方有信源采集滞后，或在较早窗口开始后才接入，就从两边同时剔除。按 `(当前值 − 前值) / 前值` 计算，超过 +10% 为上涨，低于 −10% 为下跌，边界和中间区间为持平。
- **新上榜与暂不比较**。6 小时前的全量指数为零时显示「新上榜」。当时已有热度，但剔除后没有正的可比基数，则显示「暂不比较」。
- **标签**另看首报和新参与方。首报不足 6 小时标「新」。若近 6 小时至少有 3 个参与方首次出现在当前窗口中，且占总数至少一半，标「爆」。未达到「爆」且可比涨幅超过 15% 时标「发酵中」。

在上面的例子里，假设信源在两个窗口内都可比较。04:30 的指数为 29.9，10:30 升至 58.6，涨幅约 **96%**。近 6 小时新增的 3 个参与方占全部 5 个的 60%，因此标「爆」。

### 为什么当前热度和曲线末端不同

<p align="center">
  <img src="assets/readme/heat.svg" width="672" alt="虚构热度示意。08:00 缺测时曲线断开，10:00 最新整点样本为 37，10:30 已发布的榜单和详情当前热度均为 59。">
  <br>
  <em>虚构示例。08:00 缺测，10:00 的样本为 37，10:30 的榜单读数为 59。</em>
</p>

**上榜事件的当前热度和名次来自同一份已发布榜单。** 图中 10:00 的样本只计入官方和媒体，当时最新的媒体报道发于 09:00。10:30 又有新报道和讨论加入，榜单和详情页都显示 59。历史曲线按整点计算，还会限定可比的参与方，所以最后一个点仍然是 37。未上榜但已有足够历史数据时，详情页把读数标作「最新样本」。

- **榜单小图**优先用最近 24 小时的完整样本。参与信源采集滞后时，样本可能不完整。采集追上后，系统会尝试重算近 48 小时内的不完整样本。完整点不足 2 个时，可用已有记录画虚线。总共不足 2 个点就不画线，缺少记录的小时留白。
- **详情曲线**可看 24 小时、3 天或 7 天，数据相同的区间会合并。系统从最早的样本往前推 48 小时，筛出那时已开始追踪的参与方，再用同一批参与方重算每个观测完整的小时。缺测处断线，缺口不补零。少于 3 个样本时提示数据仍在积累。
- **峰值与 24 小时变化**都来自所选区间的小时样本。峰值取区间最大值。变化率用最后一个样本与恰好早 24 小时的样本比较，前者相对后者的增减百分比取整。找不到对应样本或基数为零时显示「–」。

详情页的「为什么热」还会列出 48 小时内的独立参与方数、近 6 小时新增的参与方数和近 24 小时的报道数。来源近期更新不完整时，页面会提醒实际讨论范围可能更大。

## 订阅与开发接入

公开阅读接口匿名、只读，无需申请密钥。RSS 适合在阅读器里跟进更新，JSON 适合写程序，Agent 可以直接读 Markdown 或调用 MCP 工具。

### RSS 订阅

将下面的路径接在 `https://myhot.xyz` 之后即可订阅英文内容。中文订阅在路径前加 `/zh`，例如 `https://myhot.xyz/zh/feed.xml`。

- **精选**用 `/feed.xml` 订阅摘要，`/feed/full.xml` 订阅全文，最多保留最近 50 条。
- **全部动态**用 `/feed/all.xml` 读取近 7 天的动态，最多 50 条。
- **分类精选**可订阅 `/feed/category/software-release.xml`。把 `software-release` 换成 `agent-skill` 或 `security-advisory` 可订阅技能或漏洞公告。
- **刊物**分别使用 `/feed/daily.xml`、`/feed/weekly.xml` 和 `/feed/monthly.xml`。日报保留最近 30 期，周报和月报各保留最近 12 期。

站内全文和 RSS 全文分别受信源的 `site_fulltext` 和 `syndicate_fulltext` 权限控制。全文订阅只在授权允许且正文可用时附上全文，其余条目保留摘要与链接。

### 用公开 API 查询和同步

下面三个请求依次获取最近 24 小时的中文精选、近 7 天提到 PostgreSQL 的英文动态和当前英文热点榜。前两个请求各取最多 5 条。

```bash
base=https://myhot.xyz/api/v1

curl -fsS --compressed -G \
  "$base/items" \
  -d 'mode=selected' \
  -d 'window=24h' \
  -d 'limit=5&lang=zh'

curl -fsS --compressed -G \
  "$base/items" \
  -d 'mode=all&q=PostgreSQL' \
  -d 'window=7d&limit=5'

curl -fsS --compressed \
  "$base/hot-topics"
```

- **条目与搜索。** `/api/v1/items` 默认返回近 7 天的精选，`mode=all` 扩大范围，`category` 筛选分类，`q` 传入 2 到 200 个字符的关键词。`by=timeline` 对齐网站时间线，`by=published` 按原文发布时间排序。`limit` 范围为 1 到 100。翻页时保留查询条件，将 `page.nextCursor` 原样传给 `cursor`。
- **从榜单追到原文。** `/api/v1/hot-topics` 返回名次 `rank` 和 `storyPublicId`，热度数值在网页展示。用返回的 ID 请求 `/api/v1/stories/{publicId}` 获取事件综述和报道时间线。也可以直接打开 `links.story`。
- **读刊物。** `/api/v1/dailies/latest`、`/api/v1/weeklies/latest`、`/api/v1/monthlies/latest` 取最新一期。去掉 `/latest` 获取往期索引，或把 `latest` 换成对应的 `YYYY-MM-DD`、`YYYY-Www`、`YYYY-MM`。
- **维护完整精选副本。** 首次读 `/api/v1/selected/snapshot`，按 `nextPage` 翻完全部快照。以后把快照的 `cursor` 交给 `/api/v1/selected/changes`，逐页应用新增、修改和移除，再保存新游标。收到 `409 snapshot_required` 时重新取快照。

条目、事件、刊物和 Agent 接口默认英文，传 `lang=zh` 可读中文。精选同步接口使用独立协议。轮询条目或热点时建议至少间隔 60 秒，保存 `ETag` 并在下次请求带上 `If-None-Match`。收到 `304` 时可沿用缓存。

### 给 Agent 的两种用法

**能请求网页的 Agent** 可以从 `/llms.txt` 或 `/zh/llms.txt` 发现资源。`/api/v1/agent` 返回 Markdown 使用说明，后接 `/latest`、`/search?q=PostgreSQL`、`/hot`、`/stories/{publicId}`、`/daily`、`/weekly` 或 `/monthly` 就能读对应内容。

**支持 MCP 的客户端** 使用远程 Streamable HTTP，地址为 `https://myhot.xyz/api/mcp`。工具参数 `lang` 默认为 `en`，中文传 `zh`。

- **读近况**用 `myhot_get_latest`。默认取过去 24 小时的精选，可指定 `mode`、`window`、`category` 和 `limit`。
- **查关键词**用 `myhot_search`。传入 `q`，默认查近 7 天。
- **追一条热点**先用 `myhot_get_hot_topics` 获取最多 10 个事件，再把其中的 `storyPublicId` 传给 `myhot_get_story` 的 `public_id`。`report_limit` 默认取 20 篇报道，最多 50 篇。
- **读指定刊期**用 `myhot_get_daily`、`myhot_get_weekly` 或 `myhot_get_monthly`，分别接收 `date`、`week`、`month`，省略时读最新一期。

例如，可以让 Agent 完成一次带出处的新闻核查。

> 找出今天热点榜里和开发工具有关的事件，查阅报道时间线，区分官方已经发布的功能与第三方实测结果。每条结论附原文链接，证据不足的地方单独列出。

## 在本地运行

在这份仓库的根目录操作。使用 Node.js **24.22.1 或更新版本**。推荐用 Docker Compose 启动整个站点，开发时也可以直接运行三个进程。

### 先准备配置

首次运行下面的脚本。它从 `.env.example` 生成 `.env`，写入随机密钥和管理员密码。已有 `.env` 时跳过这一步，脚本不会覆盖已有文件。

```bash
node scripts/init-env.ts
```

**启动前选择是否采集。** 示例配置中 `COLLECT_ENABLED` 和 `MODEL_CALLS_ENABLED` 均为 `true`。如果只想试用界面，请先在 `.env` 中关闭这两个开关。

```dotenv
COLLECT_ENABLED=false
MODEL_CALLS_ENABLED=false
```

这样可以不填模型密钥。新数据库只导入信源配置，首页暂时没有新闻。要自动生成内容，请配置有效信源、填好 `LLM_API_KEY`，再把两个开关都设为小写 `true`。默认服务为 DeepSeek。换成其他 OpenAI 兼容接口时，一并检查 `LLM_BASE_URL`、`LLM_MODEL` 和 `LLM_EXTRA_JSON`。真实模型调用可能产生费用。

### 用 Docker Compose 启动

```bash
docker compose up -d --build
docker compose ps -a
```

Compose 启动 PostgreSQL 17，`setup` 执行数据库迁移并导入示范信源，成功后正常退出。其余服务持续运行。打开 `http://localhost:3000` 或 `http://localhost:3000/zh`，使用 `ADMIN_PASSWORD` 在 `/admin` 登录。

`/api/healthz` 检查 API 是否存活，`/api/readyz` 检查数据库与通知是否就绪。

### 不用 Docker 开发

本机启动 PostgreSQL 17，准备好上面的 `.env`，安装依赖，再用有建库权限的本机角色创建数据库。

```bash
npm ci
createdb myhot
```

将以下两行加入 `.env`，把 `YOUR_USER` 换成本机 PostgreSQL 角色，按需调整端口和认证方式。

`DATABASE_URL=postgres://YOUR_USER@127.0.0.1:5432/myhot`<br>
`API_BASE_URL=http://127.0.0.1:3001`

应用迁移并导入信源。

```bash
npm run db:migrate
node --env-file=.env \
  scripts/seed.ts
```

然后在三个终端分别运行 `npm run dev:api`、`npm run dev:worker` 和 `npm run dev:web`。Web 默认使用 3000 端口，API 使用 3001 端口。开发时保持采集和模型调用关闭。

### 接入一条 RSS 信源

初始目录来自 `industry/sources.json` 和 `industry/additional-sources.json`。重复导入会保留后台已修改的设置。准备开始采集时，可以用下面的步骤接入自己的信源。

1. 进入 `/admin/sources`，检查是否已有这条订阅。新建时填写 ID 和名称，选择 `rss`，把订阅地址填入 `feedUrl`，设置采集间隔。
2. 选择参与方式。`editorial` 提供新闻，`hot_signal` 只为已匹配事件贡献热度，`isolated` 不参与公开报道和热度计算。对新闻信源，按发布者身份设置分级和类别。只有获得明确许可后才开启全文。
3. 点「预览抓取」，核对标题、原文地址和发布时间。预览本身不会保存稿件。创建并启用后，到「运行」查看采集任务，到「内容诊断」检查预筛、评分、归组和语言就绪状态。

### 其他可选功能

- **外部采集。** 向 `/api/ingest/items` 推送需要 `INGEST_TOKEN` 和采集开关。自动新建的外部信源默认不公开，要发布稿件需将参与方式改为 `editorial`。
- **X 采集。** 默认关闭，需要导入账号、设置 `TWITTER_SOURCE_ENABLED=true` 并配置获授权的 Weir 或 Bright Data 服务。
- **向量召回。** 配置 `EMBEDDING_BASE_URL`、`EMBEDDING_API_KEY` 和 `EMBEDDING_MODEL`，为事件归组增加候选。
- **模型路由。** 多供应商路由默认关闭，配置相应供应商并启用 `AI_ROUTING_ENABLED=true` 后，可以使用 OpenRouter、Gemini、Groq 和 Cloudflare 翻译通道。模型请求受调用回执和额度控制，付费备用通道需要单独开启。

## 仓库结构

Web 只通过 HTTP 读取 API，Worker 负责后台任务。对外发布的内容统一从 `packages/backend/src/publication/` 读取，这一层决定某篇稿件是否可公开、当前语言的版本是否就绪。PostgreSQL 保存原始材料、稿件、事件关系、刊物、热度样本和任务状态。

| 顶层目录 | 职责 |
| --- | --- |
| `apps/` | **Web**（`web/`）用 React Router 做服务端渲染，提供双语页面和管理界面。<br>**API**（`api/`）用 Fastify 处理页面数据、RSS、公开接口、MCP 和管理员请求。Compose 另起媒体进程处理图片与分享卡片。<br>**Worker**（`worker/`）用 pg-boss 调度采集、模型任务、归组、榜单和刊物。 |
| `packages/` | `backend/` 实现采集、编辑、模型回执、事件与刊物计算。`contracts/` 定义跨进程类型、路由、接口约定和工具名称。 |
| `database/` | `migrations/` 存放 PostgreSQL 表结构和按文件名执行的迁移。 |
| `industry/` | 信源、分类、主题、评分提示词和门槛。 |
| `site/` | 品牌、站点文案、出刊时间、各步骤模型和模块注册。 |
| `modules/` | 站点专属扩展。当前没有额外注册的模块。 |
| `scripts/` | 初始化、导入、迁移、评测和验收。 |
| `docs/` | 部署、信源配置、算法说明和评测方法。 |

### 配置、算法与运维参考

调整精选时先看[评分权重](industry/prompts/selection-score.md)和[门槛配置](industry/selection.ts)，用标注样本做[精选校准](docs/selection.md)。要复核一个事件，可对照[归组规则](docs/grouping.md)和[热度计算](packages/backend/src/events/hot.ts)。

[部署手册](docs/deploy.md)涵盖 HTTPS、升级和备份。[信源手册](docs/sources.md)列出采集字段与授权设置。[OpenAPI](https://myhot.xyz/openapi-v1.json) 提供完整请求和响应结构。

## 致谢与许可

MyHOT 基于 [KKKKhazix/AIHOT](https://github.com/KKKKhazix/AIHOT) 发展。感谢原作者数字生命卡兹克提供采集、筛选、事件归组、出刊与发布的基础框架。

代码采用 [MIT 许可证](LICENSE)，保留上游版权声明。上游名称与 Logo 不在这份授权范围内。Noto Sans 与 Noto Sans SC 字体按 SIL Open Font License 1.1 使用。第三方标识归各自权利人所有，信源内容归原发布者所有，具体来源和许可见 [NOTICE](NOTICE)。

</div>
</details>

<details name="myhot-language" open>
<summary><strong>English</strong></summary>
<br>
<div align="left" lang="en">

MyHOT covers AI and computing in English and Chinese. **Top Picks** highlights developments worth reading about today. **Trending** shows which stories are drawing attention from independent sources. Open a story to follow it from the first announcement to subsequent tests, with links back to the original reporting.

<p align="center">
  <a href="https://myhot.xyz/"><strong>English site</strong></a>　·　<a href="https://myhot.xyz/zh">Chinese site</a>
</p>

## Why MyHOT exists

By the time you’ve learned a new technology, AI tools may already handle some of the work you set out to do. A demo can show a coding assistant writing a function. How well does it handle the constraints of a codebase with years of history? Does it introduce regressions? Which decisions still need a person to weigh in?

MyHOT follows AI and computing news every day, bringing release notes, independent tests and user reports together. That evidence helps readers decide which tools to try now and which skills to build over time.

## Following a story

Imagine a database called FirleafDB. Version 2.0 adds incremental backups. The project publishes instructions at 10:30, and a news outlet covers the release at 11:00. The next day, an independent team runs restore tests and finds a limitation that affects one configuration.

<p align="center">
  <img src="assets/readme/story.svg" width="672" alt="Fictional example. The announcement and press coverage describe the same 2.0 release. Restore tests on day two add a new development to that story.">
</p>

**Top Picks** can group the qualifying reports on the release together. **The story page** treats the release and the tests as separate developments and keeps each report’s source, date and original link in the timeline. **Trending** counts the same publisher once, even if it runs several articles. A new independent source adds another participant.

### Where to start

These paths refer to the English site. Prefix them with `/zh` for Chinese, as in `/zh/hot`. Switch languages from **More** in the desktop sidebar or the mobile tab bar. Legacy `/en` URLs permanently redirect to the corresponding English pages.

| Page | What you can do |
| --- | --- |
| Top Picks<br>`/` | Read headlines, summaries and recommendations. Filter by category or expand a group to see other reports. |
| All news<br>`/all` | Find a version or project by keyword and category. Browsing includes scored items with at least 40 points and public items without a score. Search can also find lower-scoring items. |
| Trending<br>`/hot` | Check ranks, changes and 24-hour trends. Open a story to see how many accounts and organizations are involved. |
| Stories<br>`/stories` | Revisit events after they leave the board and catch up on later developments. |
| Topics<br>`/topics` | Follow picks by company and model, technical field or content type. |
| Saved<br>`/starred` | Save items in this browser without signing in. Export bookmarks, read history and reading preferences to import them on another device. |

**To verify a claim**, open the coverage timeline. Sort by **Oldest first** to find the announcement, then **Newest first** to check for corrections. When matching reports exist, you can filter by **Official** or **Top picks**. The introduction, when present, is labeled **AI summary**, **Story summary** or **Report excerpt**.

### Daily, weekly and monthly briefings

All issues follow Beijing time (UTC+8). The **daily** groups the past day’s reports by story. **Weeklies and monthlies** consolidate stories that span multiple days, making it easier to follow what happened after a release.

| Issue | Default schedule and coverage |
| --- | --- |
| Daily `/daily` | Every day at 08:00, covering the previous 24 hours. Up to 12 main entries, at most 2 per source, plus up to 10 short briefs. The first entry leads the issue and the next 3 are highlights. |
| Weekly `/weekly` | Mondays at 10:00. Up to 20 stories from the previous calendar week’s dailies. |
| Monthly `/monthly` | The first of the month at 10:30. Up to 30 stories from the previous calendar month’s dailies. |

The daily checks the previous seven issues to avoid repeating old news. A follow-up normally qualifies for a main entry when the party involved takes a substantive action or at least four sources cover the new development. Other updates generally run as briefs. On a day with only routine follow-ups, some can still lead the issue. Independent evidence from multiple sources can also bring a story into the daily even if it missed Top Picks.

Rules select the entries. Weeklies and monthlies weigh placement in the daily, days of coverage, breadth of reporting and scores. A model can write the overview and introduce sections with at least three stories. It cannot add or remove entries.

## What MyHOT adds

- **Independent publishing for each language.** The worker writes English copy directly from the source material. It can go live as soon as it meets the publication rules. Chinese headlines, summaries and recommendations follow in batches. Both editions share article IDs, scores, story membership and withdrawal rules. Their home pages can differ while copy is pending.
- **Broader coverage of computing.** Software releases, installable skills and security advisories join models, products, industry news, papers, tutorials and opinion as primary categories. Categories describe what happened. Domain tags describe the fields involved. A database release can sit in Software and carry both Databases & Data Engineering and Open Source tags.
- **Community discussion tied to reporting.** Hacker News, Lobsters, Lemmy, V2EX, Bluesky and Mastodon can supply discussion signals. When a link exactly matches the source of a report, the discussion can be attached without a model call. Discussion-only signals contribute to heat.
- **Priority for incoming news.** When free-tier quotas run low, the optional multi-provider router can defer automatic article translations and Chinese copy for older items. This keeps more capacity available for new reports.

## From source to publication

<p align="center">
  <img src="assets/readme/pipeline.svg" width="672" alt="Collect and deduplicate, screen, score and rescore when needed, extract facts, write, group and publish. Articles, rankings and briefings share one public read layer.">
</p>

1. **Collect the material.** The worker reads RSS or Atom feeds, web listings and JSON endpoints on each source’s schedule. External scripts can also submit material. A normalized URL or platform item ID identifies an item. A content fingerprint tells the worker whether it has seen that version. A regular article with only a title waits for more material. Publication also requires a reliable original date.
2. **Check relevance.** Screening stops clearly unrelated items marked `BLOCK`. Both `PASS` and uncertain `UNKNOWN` results move on. Items from eligible sources receive a score and, near the cutoff, an independent second score.
3. **Extract facts and write.** The worker records categories, tags, who did what, when, the evidence and any conditions attached to the claim. Scoring and extraction can run in either order depending on model routing. The worker then writes a headline and summary, adding a recommendation for items that clear the cutoff.
4. **Group reports and remove repetition.** MyHOT first determines whether two accounts describe the same occurrence, then whether separate developments belong to the same story. It compares names, versions, dates, headlines and summaries. Optional embeddings widen the candidate pool. A model handles ambiguous cases. A roundup can reference several stories.
5. **Publish and refresh.** Eligible articles appear in each edition as its copy becomes available. Matched discussions can add heat to a story. The worker checks rankings, records hourly samples and compiles briefings on schedule. The website, RSS, JSON, Agent Markdown and MCP all read published content. Opening a page never triggers a model call.

## How Top Picks are selected

The selection score estimates how much attention a piece of news deserves. The heat index measures how much independent attention a story has received recently. A newly released technology can earn a pick before anyone else has covered it.

### Five dimensions and seven sets of weights

The scoring model receives the title, source material and timing. It does not receive the source tier, cutoff or previous score. The prompt asks it to rate each dimension with an **integer from 0 to 10**, in the order below, and compute a weighted sum. The weights add up to 10, producing a score between 0 and 100. Only the final `attentionScore` is returned.

1. **Significance.** What changed, and how much does it matter?
2. **New information.** What facts, results or methods does the reader learn?
3. **Strength of evidence.** How strong a claim does the material support? An announcement can establish that a product shipped. Its performance claims still need testing.
4. **Relevance to readers.** Who is affected, and who can learn something important from the change?
5. **Practical utility.** Can readers try something, learn a skill, adapt a method or make a better decision?

| Type of content | Weights |
| --- | :---: |
| Model release | `[3,2,2,2,1]` |
| Product or software release | `[2,2,1,2,3]` |
| Tool, prompt or installable skill | `[1,2,1,2,4]` |
| Paper or technical report | `[5,3,1,0,1]` |
| Industry event or security advisory | `[3,1,2,4,0]` |
| Opinion or analysis | `[1,3,1,4,1]` |
| Tutorial, explainer or review | `[1,1,1,3,4]` |

For a paper, the contribution and new findings carry the most weight. For a tool, the ability to reuse it matters more. Routine minor fixes generally score at most 3 on significance. A major conflict between headline and body, or a fragment too incomplete to establish what happened and at what stage, caps the total at 30.

### From score to selection

**Set the cutoff.** Official first-party sources (`T1`) start at **60**, official accounts and closely affiliated creators (`T1_5`) at **65**, and media outlets and individuals (`T2`) at **76**. Ecosystem and infrastructure sources have a floor of **70**. Benchmarks and leaderboards have a floor of **76**. The higher of the tier and class thresholds applies. Tiers without a cutoff, such as `EXCLUDE_MP`, skip selection scoring.

**Decide whether to rescore.** A first score **within 12 points of the cutoff, inclusive**, triggers an independent second score. An average at or above the cutoff makes the item a candidate. The displayed average rounds down. Outside that band, the first score decides. With a cutoff of 70, scores from 58 through 82 get a second look.

**Check for overlap and new information.** Multiple picks covering one occurrence share a group on the web. The Top Picks feed, API and sync endpoints each return one representative. A `T1` original has priority, followed by verified organizational and individual accounts tied to the subject. Within each priority level, a report with full text wins, then a higher score, then an earlier appearance. A separate write-up that repeats a known fact can stay in All news. If the story or the contribution is unclear, the candidate waits for grouping to resolve it.

> **Worked example with FirleafDB**
>
> The announcement includes instructions for incremental backups and passes screening. The official blog is a `T1` infrastructure source, so its cutoff is `max(60, 70) = 70`.
>
> Suppose the five ratings are 7, 7, 9, 5 and 7. The software-release weights give `7×2 + 7×2 + 9×1 + 5×2 + 7×3 = 68`. The two-point gap triggers a second score. A 74 brings the average to `(68 + 74) / 2 = 71`.
>
> The new backup capability adds information the picks have yet to cover. Once grouping confirms the release, the announcement earns a spot. Other qualifying reports can join the group. The next day’s restore tests reveal a limitation and can qualify as a separate development.

## How trending heat works

### Who counts

For each story, MyHOT considers valid evidence from the past **48 hours**, using the original publication time when available. It identifies community authors by platform and account. Other channels are grouped by signal group, then by owner, then by source, using the first available identifier. Isolated sources and withdrawn reports are excluded.

Each participant counts once, using the time of its latest evidence in the window. A participant with both editorial coverage and a direct signal receives the editorial weight. For evidence `h` hours old, the decay factor is `d = 0.5^(h / 24)`. It starts at 1, falls to 0.5 after 24 hours and drops out of the window at 48 hours.

| Participation | Contribution to raw heat |
| --- | --- |
| Editorial coverage, including official announcements and news reports | `2.5 × d` per participant |
| Direct discussion, such as an independent X account matched to the story | `1.0 × d` per participant |
| Community discussion | Add up `d` for distinct community authors to get `S`. Their combined contribution is `3 × ln(1 + 0.20 × S) × B`. Use `B = 1` for one community, `1.10` for two and `1.20` for three or more. |

Communities share one logarithmic term, so each additional author contributes a little less. Add the three contributions to get raw heat. The **leaderboard index** is ten times raw heat, rounded to one decimal place. The leaderboard and story page both display the headline number as a whole number.

> **Back to the fictional release.** The same outlet runs follow-ups at 09:00 and 10:30 the next day. At 10:30, the announcement is 24 hours old. Only the outlet’s latest report counts. One independent account and two authors from different communities have just joined the discussion, bringing the total to five independent participants.
>
> Editorial coverage contributes `2.5 × (0.5 + 1) = 3.75`, the direct signal adds `1`, and the community term is `3 × ln(1.4) × 1.10 ≈ 1.11`. Raw heat is about 5.86. The index is **58.6**, displayed as **59**.

### Ranking, trends and badges

A story needs **at least two independent participants**, including at least one editorial source, and a report that can be listed publicly. The board takes the top 10 by raw heat, favoring a more recent development in a tie. The worker checks every five minutes. When only time decay changes the numbers, a populated board can go up to an hour between refreshes.

- **Trend** compares the current index with the one six hours earlier. Both windows exclude participants with a source that is behind on collection or was added after the earlier window opened. The change is `(current − earlier) / earlier`. Above +10% is up, below −10% is down, and the range in between, including both boundaries, is steady.
- **New and Not comparable.** If the earlier index across all participants was zero, the trend is **New**. If there was earlier heat but no positive baseline remains after exclusions, it is **Not comparable**.
- **Badges** track first coverage and new participants. **Just in** means the first report is less than six hours old. **Surging** requires at least three participants whose first appearance in the current window was within the past six hours, accounting for at least half the total. Otherwise a comparable rise above 15% earns **Heating up**.

In the example, assume all sources are comparable across both windows. The index rose from 29.9 at 04:30 to 58.6 at 10:30, a gain of about **96%**. Three of the five participants (60%) joined in the past six hours, so the story is **Surging**.

### Why the current reading can differ from the last point

<p align="center">
  <img src="assets/readme/heat.svg" width="672" alt="Fictional heat data. A gap at 08:00 breaks the line. The latest hourly sample is 37 at 10:00. The board and current story reading both show 59 at 10:30.">
  <br>
  <em>Illustration with a missing 08:00 sample, an hourly reading of 37 at 10:00 and a board reading of 59 at 10:30.</em>
</p>

**For a ranked story, current heat and rank come from the same published leaderboard.** The 10:00 sample includes the project and the news outlet, whose latest report at that point ran at 09:00. By 10:30 another report and new discussion have brought the reading to 59 on both pages. The chart uses hourly observations and a consistent set of participants, so its last point still reads 37. An unranked story with enough history for a chart labels the reading **Latest sample**.

- **Leaderboard sparklines** favor complete hourly samples from the past 24 hours. A collection delay can leave a sample incomplete. Once collection catches up, the worker tries to repair incomplete samples from the past 48 hours. With fewer than two complete points, the sparkline can draw a dashed line using available records. There is no line with fewer than two points in total. Hours without a record stay blank.
- **Story charts** offer 24-hour, 3-day and 7-day views, combining ranges that would show identical data. MyHOT recalculates fully observed hours for a consistent group of participants whose sources were already tracked when the first sample’s 48-hour window began. Missing observations break the line. They never count as zero. With fewer than three samples the page says there is not enough data yet.
- **Peak and 24-hour change** use hourly samples in the selected range. The peak is the highest sample. Change compares the last sample with the one exactly 24 hours earlier, rounded to a whole percent. A missing or zero baseline displays a dash (–).

**Why it’s trending** also lists the number of participants over 48 hours, new participants in the past six hours and reports in the past 24 hours. If sources have fallen behind, the page warns that the discussion may be broader than the available evidence suggests.

## Subscriptions and developer access

The public read interfaces are anonymous and require no API key. Use RSS in a feed reader, JSON in an application, or Markdown and MCP with an agent.

### RSS feeds

Append a path below to `https://myhot.xyz` for English. Prefix the path with `/zh` for Chinese, as in `https://myhot.xyz/zh/feed.xml`.

- **Top Picks** carries up to 50 items. Use `/feed.xml` for summaries or `/feed/full.xml` for full text.
- **All news** at `/feed/all.xml` lists up to 50 items from the past seven days.
- **Category feeds** include `/feed/category/software-release.xml`. Replace `software-release` with `agent-skill` or `security-advisory` for skills or security advisories.
- **Briefings** use `/feed/daily.xml`, `/feed/weekly.xml` and `/feed/monthly.xml`. The feeds keep the latest 30 daily issues and 12 issues each for weeklies and monthlies.

The source settings `site_fulltext` and `syndicate_fulltext` control full text on the website and in RSS respectively. Full-text feeds include a body when it is available and the source permits syndication. Other entries carry a summary and links.

### Querying and syncing the public API

These requests fetch up to five Chinese picks from the past 24 hours, up to five English items matching PostgreSQL from the past seven days, and the current English leaderboard.

```bash
base=https://myhot.xyz/api/v1

curl -fsS --compressed -G \
  "$base/items" \
  -d 'mode=selected' \
  -d 'window=24h' \
  -d 'limit=5&lang=zh'

curl -fsS --compressed -G \
  "$base/items" \
  -d 'mode=all&q=PostgreSQL' \
  -d 'window=7d&limit=5'

curl -fsS --compressed \
  "$base/hot-topics"
```

- **Browse and search.** `/api/v1/items` defaults to Top Picks from the past seven days. Use `mode=all` for broader coverage, `category` to filter, and `q` for a query of 2 to 200 characters. `by=timeline` follows the website’s timeline. `by=published` orders by source publication time. Set `limit` from 1 to 100. To paginate, keep the query unchanged and pass `page.nextCursor` back as `cursor`.
- **Go from a ranking to the sources.** `/api/v1/hot-topics` returns `rank` and `storyPublicId`. Heat values appear on the website. Pass the returned ID to `/api/v1/stories/{publicId}` for the overview and timeline, or follow `links.story` to the story page.
- **Read briefings.** Use `/api/v1/dailies/latest`, `/api/v1/weeklies/latest` or `/api/v1/monthlies/latest` for the latest issue. Remove `/latest` for the index, or replace `latest` with a date in `YYYY-MM-DD`, an ISO week in `YYYY-Www` or a month in `YYYY-MM`.
- **Keep a complete copy of Top Picks.** Start with `/api/v1/selected/snapshot` and follow `nextPage` through the snapshot. Then send the snapshot’s `cursor` to `/api/v1/selected/changes`. Apply each page of additions, edits and removals before storing the new cursor. A `409 snapshot_required` response means it is time for a fresh snapshot.

Item, story, briefing and agent endpoints default to English and accept `lang=zh` for Chinese. The sync endpoints have their own protocol. Allow at least 60 seconds between polls of items or rankings. Save the `ETag`, send it back in `If-None-Match` and reuse the cached result on `304`.

### Two ways to connect an agent

**Agents with web access** can discover resources through `/llms.txt` or `/zh/llms.txt`. Start at `/api/v1/agent` for the Markdown guide. Append `/latest`, `/search?q=PostgreSQL`, `/hot`, `/stories/{publicId}`, `/daily`, `/weekly` or `/monthly` to retrieve content.

**MCP clients** can connect to `https://myhot.xyz/api/mcp` using remote Streamable HTTP. The `lang` argument defaults to `en`. Pass `zh` for Chinese.

- **Catch up** with `myhot_get_latest`. It defaults to picks from the past 24 hours and accepts `mode`, `window`, `category` and `limit`.
- **Search** with `myhot_search`. Pass the query as `q`. The default window is seven days.
- **Investigate a story** with `myhot_get_hot_topics`, which returns up to 10 stories. Pass a `storyPublicId` to `myhot_get_story` as `public_id`. Its `report_limit` defaults to 20 reports and accepts up to 50.
- **Read an issue** with `myhot_get_daily`, `myhot_get_weekly` or `myhot_get_monthly`. They take `date`, `week` or `month` respectively. Omit the argument for the latest issue.

For example, try asking an agent to check a story against its sources.

> Find developer tools on today’s trending board. Read the timeline for each story and separate features that have officially shipped from results reported by independent testers. Link each finding to its source and flag any claims that still lack evidence.

## Run locally

Start in the root of this checkout with Node.js **24.22.1 or later**. Docker Compose runs the whole site. For development, you can also run the three processes directly.

### Prepare the configuration

Run this script once. It creates `.env` from `.env.example` with fresh secrets and an admin password. If you already have `.env`, skip this step. The script refuses to overwrite it.

```bash
node scripts/init-env.ts
```

**Choose whether to collect news before starting the services.** The example sets both `COLLECT_ENABLED` and `MODEL_CALLS_ENABLED` to `true`. For a UI preview, change both settings in `.env` first.

```dotenv
COLLECT_ENABLED=false
MODEL_CALLS_ENABLED=false
```

This lets you run without a model key. A fresh database starts with source definitions, so the home page will be empty. To publish automatically, configure active sources, set `LLM_API_KEY` and set both switches to lowercase `true`. The default provider is DeepSeek. For another OpenAI-compatible provider, check `LLM_BASE_URL`, `LLM_MODEL` and `LLM_EXTRA_JSON` as well. Model calls can incur charges.

### Start with Docker Compose

```bash
docker compose up -d --build
docker compose ps -a
```

Compose starts PostgreSQL 17. The `setup` service applies migrations, imports example sources and exits successfully. The remaining services keep running. Open `http://localhost:3000` or `http://localhost:3000/zh`. Use `ADMIN_PASSWORD` to sign in at `/admin`.

`/api/healthz` checks whether the API is alive. `/api/readyz` checks database and notification readiness.

### Develop without Docker

Start a local PostgreSQL 17 server and prepare `.env` as above. Install the dependencies and create a database using a role with permission to do so.

```bash
npm ci
createdb myhot
```

Add these lines to `.env`. Replace `YOUR_USER` with your local PostgreSQL role and adjust the port and authentication for your installation.

`DATABASE_URL=postgres://YOUR_USER@127.0.0.1:5432/myhot`<br>
`API_BASE_URL=http://127.0.0.1:3001`

Apply migrations and import the source catalog.

```bash
npm run db:migrate
node --env-file=.env \
  scripts/seed.ts
```

Run `npm run dev:api`, `npm run dev:worker` and `npm run dev:web` in separate terminals. The web server defaults to port 3000 and the API to 3001. Keep collection and model calls disabled during development.

### Add an RSS source

The initial catalog comes from `industry/sources.json` and `industry/additional-sources.json`. Seeding again preserves existing admin settings. When you’re ready to collect news, you can add your own feed.

1. Check for an existing subscription at `/admin/sources`. For a new source, enter an ID and a name, choose `rss`, put the subscription URL in `feedUrl` and set the fetch interval.
2. Choose a participation mode. An `editorial` source supplies news, a `hot_signal` source contributes heat to matched stories, and an `isolated` source stays out of public coverage and heat. For news sources, set the tier and class according to the publisher. Enable full text only with explicit permission.
3. Choose **Preview fetch** and check the titles, original URLs and publication times. Previewing saves no articles. After creating and enabling the source, check the collection job and the item diagnostics for screening, scores, grouping and language availability.

### Other optional features

- **External collectors.** Posting to `/api/ingest/items` requires `INGEST_TOKEN` and enabled collection. Automatically created external sources start out private. Set participation to `editorial` to publish their items.
- **X collection** is off by default. Import accounts, set `TWITTER_SOURCE_ENABLED=true` and configure an authorized Weir or Bright Data provider.
- **Embedding search.** Configure `EMBEDDING_BASE_URL`, `EMBEDDING_API_KEY` and `EMBEDDING_MODEL` to retrieve more candidates for story grouping.
- **Model routing.** Multi-provider routing is off by default. With provider settings and `AI_ROUTING_ENABLED=true`, the worker can use OpenRouter, Gemini, Groq and a Cloudflare translation route. Request receipts and quotas govern model calls. Paid fallback requires separate opt-in.

## Repository layout

The web app reads the API over HTTP, and the worker runs background jobs. Every public channel reads through `packages/backend/src/publication/`, which checks whether an item is public and the requested edition is ready. PostgreSQL holds source material, articles, story relationships, issues, heat samples and job state.

| Directory | Responsibility |
| --- | --- |
| `apps/` | **Web** (`web/`) uses React Router to render bilingual pages and the admin interface on the server.<br>**API** (`api/`) uses Fastify for page data, RSS, public interfaces, MCP and admin requests. Compose runs a separate media process for images and share cards.<br>**Worker** (`worker/`) schedules collection, model calls, grouping, rankings and briefings through pg-boss. |
| `packages/` | `backend/` handles collection, editorial logic, model receipts, stories and briefings. `contracts/` defines shared types, routes, interface contracts and tool names. |
| `database/` | `migrations/` holds the PostgreSQL schema and migrations applied in filename order. |
| `industry/` | Sources, taxonomy, topics, scoring prompts and cutoffs. |
| `site/` | Brand, site copy, publication schedule, per-step models and module registration. |
| `modules/` | Site-specific extensions. No additional modules are registered in this checkout. |
| `scripts/` | Setup, imports, migrations, evaluation and validation. |
| `docs/` | Deployment, source configuration, algorithms and evaluation methods. |

### Configuration and implementation references

To tune selection, review the [scoring weights](industry/prompts/selection-score.md) and [cutoffs](industry/selection.ts), then [calibrate with labeled samples](docs/selection.md). To trace a story, see the [grouping rules](docs/grouping.md) and [heat calculation](packages/backend/src/events/hot.ts).

The [deployment guide](docs/deploy.md) covers HTTPS, upgrades and backups. The [source guide](docs/sources.md) lists collection fields and publishing permissions. The [OpenAPI specification](https://myhot.xyz/openapi-v1.json) describes the full request and response schemas.

## Acknowledgments and licensing

MyHOT builds on [KKKKhazix/AIHOT](https://github.com/KKKKhazix/AIHOT). Thank you to the original author, 数字生命卡兹克, for the underlying framework that collects, selects, groups and publishes news and compiles briefings.

The code uses the [MIT License](LICENSE) and retains the upstream copyright notice. The upstream name and logo are excluded from that license. Noto Sans and Noto Sans SC use the SIL Open Font License 1.1. Third-party marks belong to their owners, and publishers retain rights to their content. See [NOTICE](NOTICE) for sources and licensing details.

</div>
</details>

</div>
