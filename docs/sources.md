# 信源

首次启动时，`industry/sources.json` 与 `industry/additional-sources.json` 里的示范信源会被导入；日常新增、预览、试抓、改频率与启停可在后台 `/admin/sources` 操作，也可调用 `packages/backend/src/admin/sources.ts` 导出的后端函数（`previewSource`、`createSource`、`updateSource`、`fetchNow`、`listSources`）。

## 六种信源

| 类型 | 适合 | 需要 |
|---|---|---|
| `rss` | 有 RSS / Atom 的博客、媒体、Substack、公众号转 RSS 服务 | 无 |
| `web_list` | 没有 RSS 的网页列表（新闻页、博客列表、更新日志） | 写选择器；按需配置 Jina Reader 渲染（按次计费） |
| `json_list` | 返回 JSON 的接口（GitHub Releases 等） | 写字段路径 |
| `x_search` | X（推特）账号 | SocialData，或使用现有免费额度控制的 [Twitter/X 双 Provider](twitter-sources.md) |
| `mp_account` | 微信公众号 | 极致了（Dajiala）的 key，按请求计费 |
| `external` | 你自己的脚本推送进来的内容 | `INGEST_TOKEN`，见下文 |

`json_list` 的地址或配置可能携带凭据，只跟随同源重定向（协议、主机和端口都相同）。若接口搬到另一个来源，请直接更新信源地址；不要依赖跨源跳转传递认证信息。

抓取默认不连内网地址。订阅或列表地址指向自建在内网的服务时（比如同一 Docker 网络里的 RSSHub，地址写 `http://rsshub:1200/...`），在 `.env` 里设 `PRIVATE_FEED_HOSTS=rsshub`（逗号分隔的完整主机名，不区分大小写），重启 API 和 worker。放行只对 `rss` 的 `feedUrl`、`web_list` 与 `json_list` 的 `url` 本身生效，这些主机直连、不走 `EGRESS_PROXY_URL`；跳转到别的主机、文章正文、详情页、图片和图标仍按原规则拒绝内网地址，链路本地和云元数据地址（`169.254.0.0/16`、`100.100.100.200` 等）任何时候都拒绝。

每种信源认哪些配置项写在 [`config-keys.ts`](../packages/backend/src/sources/config-keys.ts)。填了不认识的配置项，保存会被拒绝、抓取会直接失败并在后台显示原因，不会悄悄退回通用解析。

确认 RSS、网页列表或 JSON 列表直接发布英文原文时，可在采集配置中填写 `"originalLanguage": "en"`。未标注语言的稿件仍要通过原题和正文的英文检查，才能进入英文版。

## 话题覆盖

示范配置启用 29 个网页列表和 29 个 RSS 或 Atom 订阅。下面按 [话题目录配置](../industry/topics.json) 列出主要信源。新增信源首次抓取最多回补两条网页或三条 RSS，后续按各自间隔增量采集。原文链接和摘要走现有授权策略，报道入选后由现有分类和标签规则进入话题页。

| 公司与模型 | 主要信源 |
|---|---|
| OpenAI / ChatGPT | OpenAI News、OpenAI Codex Releases |
| Anthropic / Claude | Anthropic News、Anthropic Engineering |
| Google / Gemini | Google DeepMind、Google Research |
| DeepSeek | DeepSeek API Changelog、vLLM Blog |
| 千问 Qwen | Qwen Code Releases、vLLM Blog |
| 月之暗面 / Kimi | Kimi Research、Kimi 资讯 |
| MiniMax | MiniMax Research |
| 智谱 GLM | Z.ai ZCode Releases、OpenRouter Blog |
| xAI / Grok | SpaceX Super Intelligence News |
| Meta / Llama | Engineering at Meta · AI、Hugging Face Blog |
| Microsoft / Copilot | Microsoft Copilot Blog、GitHub Copilot Changelog |
| NVIDIA 英伟达 | NVIDIA Blog、NVIDIA Technical Blog |
| Hugging Face | Hugging Face Blog、Hugging Face Transformers Releases |
| Cursor | Cursor Changelog |
| OpenRouter | OpenRouter Blog |

| 技术方向 | 主要信源 |
|---|---|
| Agent 智能体 | LangChain Blog、LangGraph Releases、Anthropic Engineering |
| AI 编码 | Cursor Changelog、OpenAI Codex Releases、GitHub Copilot Changelog |
| 推理能力 | DeepSeek API Changelog、Kimi Research、Interconnects |
| 多模态 | Ai2 Blog、Google DeepMind、MiniMax Research |
| 图像生成 | Black Forest Labs Blog、MiniMax Research |
| AI 视频 | Black Forest Labs Blog、MiniMax Research、Google DeepMind |
| 语音与音频 | ElevenLabs Blog、MiniMax Research |
| 具身智能 | IEEE Spectrum · Robotics、Google DeepMind、NVIDIA Technical Blog |
| 端侧 AI | Ollama Blog、vLLM Blog、MLCommons News |
| 开源生态 | Hugging Face Blog、PyTorch Blog、vLLM Blog |
| 部署工程 | vLLM Blog、NVIDIA Technical Blog、Cloudflare Blog · AI |
| 数据与训练 | Interconnects、Ahead of AI、PyTorch Blog |
| 安全对齐 | Anthropic Engineering、IEEE Spectrum · AI、Epoch AI Publications |
| MCP 与工具调用 | Model Context Protocol Blog、LangChain Blog、DeepSeek API Changelog |
| 芯片与算力 | NVIDIA Technical Blog、AMD ROCm Blog、SemiAnalysis |
| 推理加速与服务 | vLLM Blog、NVIDIA Technical Blog |
| 编程智能体 | OpenAI Codex Releases、Cursor Changelog、GitHub Copilot Changelog |
| 智能体记忆与上下文 | LangChain Blog、LanceDB Blog、OpenRouter Blog |
| 强化学习 | PyTorch Blog、Hugging Face Blog |
| 模型压缩与量化 | [TorchAO](https://github.com/pytorch/ao/releases)、[Compressed Tensors](https://github.com/vllm-project/compressed-tensors/releases) |
| 向量检索与嵌入 | Pinecone Blog、Weaviate Blog、LanceDB Blog |
| AI 科学发现 | Google DeepMind、Google Research、Epoch AI Publications |

| 内容类型 | 主要信源 |
|---|---|
| 模型发布 | OpenAI News、Google DeepMind、MiniMax Research |
| 产品更新 | Cursor Changelog、Replit Blog、OpenRouter Blog |
| 论文研究 | Ai2 Blog、Berkeley AI Research、Google Research |
| 评测基准 | MLCommons News、Epoch AI Publications、Kimi Research |
| 教程实践 | Ahead of AI、NVIDIA Technical Blog、InfoQ · AI and ML |
| 大佬观点 | Simon Willison、Import AI、Interconnects |
| 现象与趋势 | WIRED · AI、MIT Technology Review · AI、The Register · AI and ML |
| 行业动态 | TechCrunch · AI、The Verge · AI、The Register · AI and ML |
| 政策监管 | European Commission · AI Act News、WIRED · AI、The Register · AI and ML |
| 软件版本发布 | PyTorch、LangGraph 等项目发布页 |
| 技能包与用法 | Anthropic Skills · Updates、OpenAI Skills · Updates |
| 漏洞与修复公告 | CISA Advisories、Debian Security Advisories |
| 融资与并购、财报与上市 | Crunchbase News · AI、TechCrunch · AI |
| 定价与配额 | OpenRouter Blog、OpenAI News、GitHub Copilot Changelog |
| 工程实践与复盘 | Anthropic Engineering、Cloudflare Blog、Databricks Blog |

现有 Docker 站点升级后可运行 `docker compose exec -T worker node scripts/seed.ts` 导入缺少的信源。导入后，自动调度开始抓取。可在 `/about#how` 的采集区查看公开信源数量，在后台“信源”页核对每个来源的最近采集结果。

本项目的[扩展信源目录](../industry/additional-sources.json)包含 203 个 RSS 或 Atom 订阅、5 个网页列表、19 个 JSON 接口和 195 个 GitHub 项目发布页，覆盖 AI、计算机技术、开源项目与 Agent 技能。开源发布归入现有“生态与基础设施”类别，保留原有评分流程。同一发布方的频道和仓库按已知归属合并计热。扩展目录从实际导入时刻收集有可核对发布日期的条目，首次检查分散在 12 分钟内。重新执行导入会保留已有配置和起点。扩展目录使用直接公开请求，GitHub 发布页每四小时轮询，其他扩展信源每 45 到 90 分钟轮询。站内与订阅全文保持关闭。

后台分别按等级、技术领域和发布渠道筛选信源。“生态与基础设施”是精选门槛所用的信源类别。领域和发布渠道标签由 [目录归类](../industry/source-domains.ts) 在导入时添加，或按 [分类升级步骤](deploy.md#分类升级与既有数据) 回填已有信源。仓库发布源可标为开源生态，具体技术领域依据项目或频道主题补充。信源标签不决定单篇文章的主分类。

## 先预览，再创建

在后台 `/admin/sources` 新建或调用 `packages/backend/src/admin/sources.ts` 的 `previewSource` / `createSource` 时，传入 ID、名称、类型，以及对应[下一节](#每种信源怎么配置)的配置对象 `config`（不要额外套一层 `kind` 或 `config`）。

名称里全角括号中的备注（比如“某媒体（热点 RSS）”）只给后台看，读者在网页、RSS、Agent Markdown、MCP 和搜索里看到的是去掉备注的名字；X 账号写成 `X：显示名 (@handle)` 的，读者只看到显示名。公开 API 的 JSON 里仍是完整的名字。

`rss`、`web_list`、`json_list`、`x_search` 可以点“预览抓取”：显示条目总数和前 20 条的标题、原文链接、发布时间、摘要，不把条目存入文章库。检查抓到的是文章而不是导航，日期与原文一致，再点“创建”。预览和正式采集套用同一组过滤（地址前缀、分类、噪声词、地址改写、`publishedAfter`），看到的就是正式采集会收的条目；但它不等于完成生产采集，也不经过后续详情补齐、精选和公开发布流程。

RSS、网页和普通 JSON 列表可设置 `minIntervalMinutes`（1 至 1440 的整数）。后台设置、每日频率调整和模块用途只能将采集间隔保持在下限或更长；“立即抓取”仍可手动执行。

预览仍会发出抓取请求；X 和 Jina 预览也可能产生费用，经过付费回执和预算。`COLLECT_ENABLED=false` 只关闭后台自动采集，不能用它来保证手动预览不访问外部服务。下面的本地 HTML/JSON 示例不需要任何 API key。

## 每种信源怎么配置

### rss

```json
{ "feedUrl": "https://example.com/feed.xml" }
```

可选：`summaryIsBody`（确认文字订阅里的摘要就是全文时，将 RSS 的 `description`、Atom 的 `summary` 当正文，不再去抓原文页）、`allowCategories` / `denyCategories`（按订阅里的分类过滤）。

所有信源的 YouTube、Vimeo 视频播放页都不作为文章正文提取。Media RSS 的视频描述保留为摘要，即使设置了 `summaryIsBody` 也不会把描述当成视频字幕；订阅通过 `content` / `content:encoded` 提供的真实文字仍可使用。其他文章中嵌入视频，不影响文章本身的正文读取。

文章正文中的原生视频保留媒体地址和候选格式，使用浏览器控件手动播放。网页视频文件由浏览器直连原站，封面沿用图片代理。播放器不自动播放、不循环，预加载提示设为 `none`。网页里的 YouTube 和 Vimeo 播放器会保留原平台的观看链接。没有媒体地址和可用封面的播放器只保留后备文字。Markdown 和允许再分发的全文 RSS 保留正文的视频结构，能否播放取决于阅读器。

文章插图里内嵌的 SVG 图不保留图形本身（颜色和字体依赖原站样式表），换成原站给这张图写的无障碍文字说明（`aria-label`、`aria-labelledby` 指向的文字，或图里的 `<title>`、`<desc>`），作为纯文字放在图原来的位置；同一张图的宽窄两版只留一份，插图里已经显示的文字（图注、小标题）不重复。没有文字说明的图和插图之外的 SVG 图标照旧去掉。

没有网页的播客单集（没有 `<link>`、`guid` 也不是网址），原文链接用它的音频或视频文件，浏览器可以直接播放；这类单集不抓网页，按订阅里的文字处理。

### web_list

支持普通 CSS 选择器，`div` 列表也能采集。关键是 `itemSelector` 要选中**每条新闻**，而不是包住所有新闻的容器。例如：

```html
<div class="news-list">
  <div class="news-item">
    <h2><a href="/posts/first">第一条示例新闻</a></h2>
    <time datetime="2026-10-01T09:00:00+08:00">10 月 1 日</time>
  </div>
  <div class="news-item">
    <h2><a href="/posts/second">第二条示例新闻</a></h2>
    <time datetime="2026-10-01T10:00:00+08:00">10 月 1 日</time>
  </div>
</div>
```

对应配置（`example.com` 是占位地址，换成目标网页；可运行版本见[本地示例](#本地跑通-htmljson-示例)）：

```json
{
  "url": "https://example.com/news",
  "parseMode": "html",
  "itemSelector": ".news-list > .news-item",
  "linkSelector": "h2 a",
  "titleSelector": "h2 a",
  "publishedAtSelector": "time",
  "allowUrlPrefixes": ["https://example.com/posts/"]
}
```

- `itemSelector` 在整个页面找条目；`linkSelector`、`titleSelector` 在每个条目内取第一个匹配节点，也可以匹配条目自身。选 `.news-list` 只会得到一个容器，通常只取到第一条新闻；只写 `div` 又会混入嵌套容器。要选重复出现的新闻节点。
- 链接取自 `href`；`/posts/first` 等相对链接按列表重定向后的最终地址解析，也可用 `baseUrl` 指定基准地址。标题取节点文字。重复链接会合并；Markdown 列表先出现“Read more”等按钮、后出现真实标题时，使用真实标题。指向列表自身的链接通常会跳过。
- 日期在条目内查找 `publishedAtSelector`，依次尝试 `datetime`、`content`、`title` 属性和文字，无法解析的提示文字不会遮住同一节点的有效日期。没有时区的日期时间可用 `publishedAtUtcOffset`（默认 `+08:00`）；自带时区的时间保留原时区语义，纯 `YYYY-MM-DD` 按该信源时区（`publishedAtUtcOffset`）的零点读，`publicationTime` 保留这个日历日。不完整的月份、产品版本号和不存在的日历日期不作为发布日期。
- `parseMode`：普通网页默认 `html`；`markdown` 按 Markdown 链接读；`docusaurus_changelog` 读更新日志标题；`intercom_changelog` 按 Intercom 帮助中心的日期章节读取标题和正文，每节保留自己的网址锚点，默认按 UTC 日历日读取，也可指定 `publishedAtUtcOffset`。需要 Jina 时，显式把 `url` 写成 `https://r.jina.ai/https://目标站/路径` 并配置 `JINA_API_KEY`，不是抓不到就自动切换。Jina 默认返回 Markdown；要继续使用 CSS 选择器，显式设 `parseMode: "html"`。
- `detail`：列表缺日期、标题或摘要时抓详情页补齐（`publishedAtSelector`、`titleSelector`、`summarySelector` 等）。`maxFetches` 是每轮最多读几篇详情页，不设时为 0，即一篇都不读：每读一篇就多一次请求，所以要信源自己声明。读取失败或本轮 `maxFetches` 用完的条目，后续抓取继续补全；补元数据时保留已确认的正文。已有真实标题不会因为列表仍写“Read the Blog”而被换回按钮文字，也不会仅因标题较长再次读取详情。需要强制使用详情标题时设置 `titleAuthoritative: true`。详情页和正文提取读到不带时区的时间时，先用 `detail.publishedAtUtcOffset`，未设则继承信源的 `publishedAtUtcOffset`，两处都未设时默认 `+08:00`。RSS、JSON 列表也可以用 `detail`。
- Jina 列表的 `detail.titleRegex`、`publishedAtRegex` 匹配 Jina 文本，可共用同一次详情响应；CSS 选择器读取原站 HTML。应按实际可读取的页面选择规则。
- `allowUrlPrefixes` / `denyUrlPrefixes`：只收某些路径下的文章。

### json_list

假设接口返回下面的结构，`itemsPath` 指向数组，其他字段路径相对**每个数组元素**填写。路径用点分隔，不是 JSONPath，不写 `$` 或 `[*]`。

```json
{
  "data": {
    "items": [
      {
        "id": "first",
        "title": "第一条示例新闻",
        "url": "https://example.com/posts/first",
        "summary": "第一条新闻的摘要。",
        "published_at": "2026-10-01T09:00:00+08:00"
      }
    ]
  }
}
```

对应配置：

```json
{
  "url": "https://example.com/api/news",
  "mode": "json_api",
  "itemsPath": "data.items",
  "titlePaths": ["title"],
  "urlTemplate": "{raw:url}",
  "summaryPaths": ["summary"],
  "publishedAtPath": "published_at",
  "externalIdPath": "id"
}
```

- 接口本身返回数组时，省略 `itemsPath`。`titlePaths`、`summaryPaths`、`authorPaths` 是候选路径数组，按顺序取第一个非空值，例如 `["title", "name"]`。
- 已有完整网址时用 `{raw:url}`；只有 slug 时可用 `https://example.com/posts/{slug}`。`{字段路径}` 会编码字段值，`{raw:字段路径}` 原样插入。JSON 列表不会自动把相对网址补成绝对网址，模板应产出完整的 HTTP(S) 地址。
- `summaryIsBody`：确认接口里的摘要就是全文时设为 `true`，把 `summaryPaths` 取到的文字当正文，不再去抓原文页。
- 日期建议返回带时区的 ISO 字符串；`2026-09-30 17:43:58` 这类不带时区的时间，与网页列表一样按 `publishedAtUtcOffset` 读（默认 `+08:00`）；数字时间戳分别设 `publishedAtUnit: "epoch_s"`（秒）或 `"epoch_ms"`（毫秒），`20261001` 这类日期设 `"yyyymmdd"`。
- 缺少标题或无法生成链接的条目会跳过。非空数组全部映射失败时，会报 `no items mapped (check title/url paths)`；路径不是数组时，报错会指出配置里的路径、它停在哪一层、那一层有哪些键，响应体带 `message`/`msg`/`error` 字符串时还会附上原话，例如 `items path data.list did not resolve to an array: found nothing at data (keys: total, rows)`。

### Hacker News 讨论

要接入 Hacker News 讨论时，新建 JSON 接口信源，采集配置只填 `{"adapter":"hacker_news"}`，参与方式选「热度信号」。采集间隔使用信源设置的值。后台「预览抓取」列出已精确匹配的报道链接，预览不写入内容。接入使用 [Hacker News 官方公开 API](https://github.com/HackerNews/API)，无需密钥。

每次查看最多 500 条新帖与 100 条热帖。链接按站点已有规则去跟踪参数并规范化，再匹配一篇已公开、已归组的编辑报道。相同链接指向多个事件时跳过。讨论不会创建事件，也不会调用模型。只为命中的主题读取评论，每帖最多 60 条，每次合计最多 240 条，先读主评论，再读回复。

热度沿用榜单的 48 小时窗口。作者以官方 API 的账号为准，提交和评论都可以贡献，同一账号在同一个事件里只计一次，投票仅记作采集统计。首次采集只计信源创建之后的参与记录。后台抓取记录列出匹配、投票、评论读取和截断数量。

### 社区讨论与公共平台 API

除了上述 Hacker News 讨论外，还可以新建 `json_list` 热度信号信源并填入以下免密钥社区适配器：

- `{"adapter":"lobsters"}`：Lobsters 热门与最新讨论（`lobste.rs`）。
- `{"adapter":"lemmy"}`：Lemmy 科技与编程社区讨论（`lemmy.world`、`programming.dev`）。
- `{"adapter":"v2ex"}`：V2EX 热门与最新主题讨论（`v2ex.com`）。
- `{"adapter":"bluesky"}`：Bluesky AT Protocol 公开 API（`public.api.bsky.app` 科技、AI、开源与安全信息流及回复线程）。
- `{"adapter":"mastodon"}`：Mastodon 实例公开 v1 API（`mastodon.social`、`hachyderm.io`、`fosstodon.org`、`infosec.exchange` 热门帖、AI 标签流与回复上下文）。

使用普通 `json_list` 接入以下公开平台 API 时，后端会自动从 `.env` 注入对应凭据，无需把密钥写进信源地址：

- **GitHub REST API**（`https://api.github.com/...`）：选填 `GITHUB_TOKEN`，以 `Authorization: Bearer` 提升配额。
- **Stack Exchange API**（`https://api.stackexchange.com/...`）：免密钥即可使用（300 次/天）；选填 `STACKEXCHANGE_API_KEY` 自动附加 `key` 参数，将配额提升至 10,000 次/天。
- **YouTube Data API v3**（`https://www.googleapis.com/youtube/v3/...`）：需配置 `YOUTUBE_API_KEY`，后端自动以 `x-goog-api-key` 请求头发送（默认预置的 `json-youtube-ai-search` 保持暂停，配好 Key 后在后台启用即可）。频道订阅也可直接用免费无额度的 YouTube Atom 地址 `https://www.youtube.com/feeds/videos.xml?channel_id=<频道ID>` 接入 `rss` 信源。

### 本地跑通 HTML/JSON 示例

仓库提供两份虚构示例：[news.html](examples/sources/news.html) 和 [news.json](examples/sources/news.json)，各有两条新闻。它们用于核对选择器和字段映射，不是运营信源；示例文章链接不提供正文。

在仓库根目录、Node.js 24.22.1 以上运行以下命令。服务只监听本机，只提供这两份文件；用 `Ctrl+C` 停止。

```bash
node --input-type=module -e '
import http from "node:http";
import { readFileSync } from "node:fs";
const files = {
  "/news.html": ["text/html; charset=utf-8", readFileSync("docs/examples/sources/news.html")],
  "/news.json": ["application/json", readFileSync("docs/examples/sources/news.json")]
};
http.createServer((req, res) => {
  const file = files[req.url];
  res.writeHead(file ? 200 : 404, { "content-type": file ? file[0] : "text/plain" });
  res.end(file ? file[1] : "Not found");
}).listen(8787, "127.0.0.1");'
```

在同一台机器上，按[非 Docker 部署方式](deploy.md#不用-docker)准备好数据库，用 `npm run dev:api`、`npm run dev:web` 运行开发 API 和网页，保持采集、模型和 IndexNow 开关关闭，不启动 worker。仅为此次本机示例，在开发 API 进程设置 `ALLOW_PRIVATE_NETWORK_FETCH=true` 后重启；默认禁止抓内网地址，生产环境拒绝启用此项，验证后移除。若 API 在容器或另一台服务器，`127.0.0.1` 指向它自己，此命令的地址不能直接用于该部署。

分别选择 `web_list`、`json_list`，粘贴配置并点“预览抓取”，无需创建信源：

```json
{
  "url": "http://127.0.0.1:8787/news.html",
  "parseMode": "html",
  "itemSelector": ".news-list > .news-item",
  "linkSelector": "h2 a",
  "titleSelector": "h2 a",
  "publishedAtSelector": "time",
  "allowUrlPrefixes": ["http://127.0.0.1:8787/posts/"]
}
```

```json
{
  "url": "http://127.0.0.1:8787/news.json",
  "mode": "json_api",
  "itemsPath": "data.items",
  "titlePaths": ["title"],
  "urlTemplate": "http://127.0.0.1:8787/posts/{id}",
  "summaryPaths": ["summary"],
  "publishedAtPath": "published_at",
  "externalIdPath": "id"
}
```

两次都应显示 **2 条**，依次为下表内容。JSON 示例还显示对应摘要，HTML 示例没有配置摘要提取。预览 API 的日期是 UTC，后台界面按 `+08:00` 显示为 09:00 和 10:00。

| 标题 | 原文链接 | 预览 API 的 publishedAt |
|---|---|---|
| 第一条示例新闻 | `http://127.0.0.1:8787/posts/first` | `2026-10-01T01:00:00.000Z` |
| 第二条示例新闻 | `http://127.0.0.1:8787/posts/second` | `2026-10-01T02:00:00.000Z` |

可以把 HTML 的 `itemSelector` 暂改成 `.news-list` 对照：只会返回第一条。改回 `.news-list > .news-item` 后恢复两条，这就是“列表容器”和“每条新闻”的区别。

抓真实网页时先看原始 HTTP 响应中有没有新闻节点。普通 HTML 模式不执行 JavaScript；浏览器里看得到、响应里没有的内容，不能靠换一个 CSS 选择器生成。优先找 RSS 或 JSON 接口，或按需配置 Jina / 自己维护的外部采集。`no items matched (html)` 还可能是选择器不匹配、没有 `href` 或标题、链接被前缀规则过滤；先核对响应与配置，不必先更换采集器。

### x_search

这类信源使用 SocialData 搜索，不是把 X 个人主页 URL 填入网页列表。以 `https://x.com/SomeAccount` 为例，取用户名 `SomeAccount`，不要包含 `@` 或整段 URL：

```json
{ "query": "from:SomeAccount -filter:replies", "searchType": "Latest" }
```

`SomeAccount` 是占位用户名，换成你要关注的真实账号。`-filter:replies` 排除回复；`Latest` 按最新内容查找。

在后端运行环境的 `.env` 配置 `SOCIALDATA_API_KEY`，重启 API（预览）和 worker（定时采集）后生效；不要把 key 写进信源 JSON 或提交到仓库。先在后台“设置 → 付费请求上限”检查 SocialData 额度，再按需预览。未配置 key 会报 `SOCIALDATA_API_KEY is not configured`；服务拒绝请求或预算熔断时看后台错误原因。预览可能有付费请求，本文不要求用真实服务验证，结果取决于账号和服务当时的返回。

生产自动采集时，普通账号会被自动合并成一次搜索（每次最多二十几个账号），省请求数；单个信源的手动预览不是合并采集。

通过 Weir 或 Bright Data 托管采集的 X 信源会保存提供方返回的原帖正文、图片及可用的 X 视频地址。Weir 搜索返回 X 长文时，正文任务使用该帖子的 ID 补取长文、原图和可用视频，并记入同一套免费额度与回执。网页的正文抽取和 X 的原文采集都不调用大模型。获准在站内展示全文时，详情页以内嵌播放器提供 X 的 MP4，只有预览图的视频保留原帖入口。

### mp_account

```json
{ "ghid": "gh_xxxxxxxx", "nickname": "公众号名称" }
```

`ghid` 填公众号原始 ID，`nickname` 填公众号名称。在后端 `.env` 配置 `DAJIALA_KEY` 后，Worker 会按计划通过极致了（Dajiala）接口采集新文章（经过付费回执与预算上限）。若由自有外部采集工具推送，可使用 `external` 类型并调用[外部推送接口](#外部推送接口)。

## 分级、参与方式与全文

- **分级** `tier`：`T1` 官方一手（官网、官方博客、机构）、`T1_5` 官方账号与准官方创作者、`T2` 媒体与个人、`EXCLUDE_MP` 不参与精选。入选门槛按分级不同（`industry/selection.ts`）。
- **信源类别**（可选）：日常内容主要写给开发者或业内的官方信源，可以在后台“信源”页选一个类别（`industry/selection.ts` 的 `classes`），入选门槛抬到不低于类别的数，见 [精选与校准](selection.md#门槛industryselectionts)。`industry/sources.json` 不带这一项，导入后在后台设。
- **参与方式** `participation_mode`：`editorial` 进精选和全部动态；`hot_signal` 不单独展示，只作为“大家在讨论什么”的热度证据；`isolated` 不进任何公开页面。
- **一手**：只有 `T1` 算一手，不单独设置。同一条新闻有几篇报道时，代表报道优先选一手的，事件页也优先展示一手报道。
- **发布方**（可选，写在 `config` 里）：
  - `publisherUrlPrefixes`：`T1` 信源自己文章网址的前缀，比如 `["https://example.com/blog/"]`。别的信源（聚合站、转帖）带来的这些网址的文章，只要能认定是唯一一个官方信源的，就改记到它名下。网页列表信源不写时，认它自己列表所在的路径（这篇也要在它的列表里出现过）。
  - `publisherRole`：`T1_5` 账号的身份，`organization`（机构官方账号）或 `person`（官方人员）。再填上信源的 `owner_entity_id`（`industry/taxonomy.ts` 的 `ENTITIES` id），这个账号发的、主体正是这家公司的新闻，就能当代表报道（排在 `T1` 之后）。
- **全文**：`site_fulltext` 决定站内能不能显示全文，`syndicate_fulltext` 决定全文 RSS 能不能带正文。两者**默认都关**，只显示摘要和原文链接；来源明确允许时再打开。公众号、付费墙内容不会因为技术上抓得到就获得全文展示。启用站内全文后，仅提供摘要的 RSS 或 JSON 条目会尝试从公开文章页补取正文。MyHOT 的 Worker 会把入选且获准展示全文的非英语正文译为英文。读者可以切换回原文。内文图片和订阅附带的图片走站内图片代理。

## 抓取频率

后台信源页支持 7、30、90 天和全部历史四个窗口，均按北京时间自然日计算。抓取成功率的分母为单源成功和单源失败，供应商故障与额度不足单列，304 计为成功。预筛通过率的分母为已通过和已拦截，待处理和跳过单列。批量调整会逐个记录原设置及新设置。

质量分数用于筛选信源。编辑信源按抓取可靠性、预筛通过率、精选率和独家首发率加权。热点信号信源按抓取可靠性和贡献过的热点数加权。两种分数都会按样本量收缩，少于五个样本时显示为新信源。

每个信源有自己的抓取间隔。每天 04:25 会按近 7 天的产出自动调整。免费的 T1 编辑信源默认每 10 分钟检查，普通编辑信源按产出在 15 至 60 分钟之间调整。X 账号和经 Jina 读取的网页列表最长 120 分钟，只作热度证据的信源最长 180 分钟。Jina 列表间隔至少 60 分钟，设置了 `minIntervalMinutes` 的信源遵守各自的下限。合并搜索的 X 账号跟着合并后的节奏：进精选的半小时一次，只作热度证据的一小时一次。

抓取失败不推进位置，下次从同一处继续；连续失败的信源在后台标红，每周一会生成一份信源周报（配置了 Webhook Hub 告警时发送）。

「7 天没有新内容」按**信源自己的节奏**判断，而不是一个固定的窗口：日报和周报里分两类。**超出自身更新节奏**的排在前面，先对照原站（把最近 90 天的**产出日**去重到「天」，相邻两天的间隔取中位数当它的节奏；至少有 4 个这样的日子才算有节奏，静默时长要超过中位间隔的 4 倍才算超）。产出日取该条内容的发布时间，页面没给时间就用我们发现它的那天；**一次首次导入算一天**——它是一次交付，发布时间往回铺多远都不算多次产出（否则一个从没产出过的源会显得很准时，跨月的首次导入还会把中位间隔撑大，把一个已经安静的源藏起来）。窗口只算这 90 天里的产出日，更早的历史说明不了它现在多久发一次；发现时间与发布时间没有固定先后，任一个落在窗口内就读，产出日再按窗口夹一次。**判断不了节奏的仍然列出**，但不当作故障，分两种：窗口内没有可比较的产出（它产出过，只是都在窗口外），以及从未收到过内容（那是采集问题）；在自身节奏内的不再列出。抓取间隔 `interval_minutes` 不参与判断——它表示我们多久看一次，不是它多久发一次。

## 规则：旧文不刷屏

首次发现时原文已经发布超过 48 小时的资料、新信源第一次导入的存量条目、标记为回灌的推送，都按原文时间归档：不进入“今天”，也不推送。没有可信发布时间的资料先不公开（不进公开列表、精选、报告、热点和推送），从原信源或原文页读到日期后再判断新旧。这条规则所有入口共用，防止一次性导入历史内容刷屏。

新信源第一次导入时，只取列表里前 `_aihot.initialBackfillLimit` 条（默认 30）、`_aihot.initialBackfillMonths` 个月以内（默认 12）的条目。之后的抓取只收发布时间在信源第一次导入前 48 小时以内或之后的条目，列表里更早的存量不再进来，不会为整个订阅存档付费；第一次导入以后发布的条目，排在长列表第几条都会收。列表上没有发布时间的条目照收，按上面的规则等读到日期再判断。X 账号按抓取位置往后读，不受这条限制。

如果只想从一个固定时间之后开始监控，可在 RSS、网页列表、JSON 配置中设置 `publishedAfter`，例如 `"2026-10-01T00:00:00.000Z"`。必须是完整的 UTC 时间，可省略毫秒；预览、首次和后续采集都只接受**严格晚于**它且发布日期可信的条目，未知日期也会排除。起点当天的单页更新章节若仍使用同一发布日期，之后追加的内容也不会被纳入；选择起点时要把这个限制考虑进去。

## 外部推送接口

自己写脚本抓的内容，可以推进站里，走和普通采集一样的判重、精选和归组。

```
POST /api/ingest/items
Authorization: Bearer <INGEST_TOKEN>
Content-Type: application/json

{
  "sourceId": "my-crawler",
  "sourceName": "我的抓取脚本",
  "items": [
    { "title": "必填", "url": "必填", "publishedAt": "2026-10-01T08:00:00+08:00", "author": "可选" }
  ]
}
```

- `INGEST_TOKEN` 在 `.env` 里设置，至少 16 位；不设置时接口一律返回 401。
- 每次最多 50 条，超过返回 413。每个客户端每分钟能推几次由 `INGEST_RATE_LIMIT` 决定：`docker compose` 默认 10，超过返回 429（带 `Retry-After: 60`）；不用 Docker 时默认不限，前面没有反向代理限流的话在 `.env` 里设上，设成 0 表示不限。
- 返回 `{"ok": true, "created": <新建条数>}`。不是 JSON 对象的条目、缺标题或网址的条目会被跳过，同一请求里重复的网址只取第一条。
- `sourceId` 不存在时会自动建一个 `external` 信源，默认不进公开页面：到后台把它的参与方式改成 `editorial` 才会出现在站上。
- 在后台暂停信源后，推送接口返回 409，不再接收新文章；恢复信源后可以继续推送。
- 条目的 `raw._aihot.backfill` 为 `true` 时按历史回灌处理（不进入“今天”、不推送）。
