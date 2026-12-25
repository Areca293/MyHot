[简体中文](README.md) · **English**

# MyHOT

![The MyHOT wordmark with a teal line pattern on a dark background](assets/readme/cover.svg)

MyHOT covers AI and computing in English and Chinese, including model releases, software, open source projects and Agent Skills. Browse the top picks for releases worth catching up on, see which stories are drawing discussion, and follow each story’s timeline back to the original reporting.

[English · myhot.xyz](https://myhot.xyz/) · [中文 · myhot.xyz/zh](https://myhot.xyz/zh)

[Selection rules](#how-top-picks-are-selected) · [Heat calculation](#how-trending-heat-works) · [Run locally](#run-locally)

English uses the root path and Chinese uses `/zh`. Switch editions from **More** in the desktop sidebar or the **More** tab on mobile. Legacy `/en` URLs permanently redirect to their English equivalents.

## Why MyHOT exists

AI tools change quickly, which can make it hard to decide what to learn next. MyHOT follows developments in AI and computing every day so readers can see what these tools can do in practice and where human judgment and verification still matter. That gives readers a basis for choosing which technologies to try and which skills to build over time.

## Read and connect

### Readers

- **Top Picks and All news.** Start with the picks on the home page, or browse and search a wider set of public items in All news. Both feeds have category filters. [All news](https://myhot.xyz/all) · [全部动态](https://myhot.xyz/zh/all)
- **Trending and stories.** Open a story from the rankings or the archive for its overview, developments, reporting timeline and original links. [Trending](https://myhot.xyz/hot) · [热点榜](https://myhot.xyz/zh/hot) · [Stories](https://myhot.xyz/stories) · [事件归档](https://myhot.xyz/zh/stories)
- **Daily, weekly and monthly briefings.** The daily organizes the previous day’s news by story. Weeklies and monthlies draw from the dailies. The default schedule is 08:00 daily, 10:00 on Mondays and 10:30 on the first of each month, all in Beijing time. [Daily](https://myhot.xyz/daily) · [日报](https://myhot.xyz/zh/daily) · [Weekly](https://myhot.xyz/weekly) · [周报](https://myhot.xyz/zh/weekly) · [Monthly](https://myhot.xyz/monthly) · [月报](https://myhot.xyz/zh/monthly)
- **Topics.** Follow companies and models, technical fields, or types of content. [Topics](https://myhot.xyz/topics) · [主题](https://myhot.xyz/zh/topics)

[![The masthead, issue date and coverage window on the MyHOT AI Daily briefing](assets/readme/daily.webp)](https://myhot.xyz/daily/2026-12-25)

### Developers

- **Read public data.** `/api/v1/` covers items, search, trending stories, reporting timelines and briefings. Reader endpoints default to English and accept `lang=zh` for Chinese. The public trending endpoint returns ranks. The website also shows the heat index. [Sample items response](https://myhot.xyz/api/v1/items?limit=1) · [OpenAPI](https://myhot.xyz/openapi-v1.json)
- **Run your own site.** Start with the sources, prompts and cutoffs in the repository or supply your own. The local `/admin` interface lets administrators manage and test sources, inspect items and configure models. `COLLECT_ENABLED` controls collection and `MODEL_CALLS_ENABLED` controls model calls. [Source configuration](docs/sources.md) · [Customization](docs/customize.md)

### Agents and subscriptions

- **MCP.** Connect to `https://myhot.xyz/api/mcp` over anonymous, read-only Streamable HTTP. Seven tools cover recent news, search, trending stories, story details and the three briefing types. The `lang` tool argument defaults to `en`. Use `zh` for Chinese.
- **Agent Markdown.** Start at `/api/v1/agent` for a navigable Markdown API. [English entry point](https://myhot.xyz/api/v1/agent) · [Chinese entry point](https://myhot.xyz/api/v1/agent?lang=zh)
- **RSS.** Subscribe to picks, all news, categories or any of the three briefings. Full-text feeds include bodies as source permissions and availability allow. Prefix any English feed path with `/zh` for Chinese. [Top Picks RSS](https://myhot.xyz/feed.xml) · [Chinese Top Picks RSS](https://myhot.xyz/zh/feed.xml)

These read interfaces come with the site. See the [English connection guide](https://myhot.xyz/agent), [Chinese connection guide](https://myhot.xyz/zh/agent), [English llms.txt](https://myhot.xyz/llms.txt) and [Chinese llms.txt](https://myhot.xyz/zh/llms.txt) for feed URLs and client setup.

## From source to publication

![The pipeline collects and deduplicates items, screens and scores them, writes briefs, groups stories and publishes the resulting rankings and briefings](assets/readme/pipeline.svg)

1. **Collect and deduplicate.** The worker reads RSS, web listings, JSON sources and other inputs. Normalized URLs or platform item IDs identify material, and content fingerprints detect versions already processed. A regular article with only a title waits for more material. Public listings require a reliable original publication time. [Source rules](docs/sources.md#规则旧文不刷屏)
2. **Screen, score and write.** Relevance screening blocks clearly unrelated material. Eligible items are scored and rescored as needed. The worker extracts categories, tags and facts and writes reader-facing headlines and summaries, with a recommendation for items that clear the score cutoff.
3. **Group reports into stories.** Reports about the same occurrence share a fact, and later developments join the same story. Grouping uses headlines, summaries, names, versions and dates. It also uses embeddings to find candidates when configured, and asks a model about ambiguous relationships. [Story grouping](docs/grouping.md)
4. **Compute and publish.** Editorial reports supply evidence. Matched discussion signals contribute heat. The worker calculates rankings, records hourly samples and assembles briefings on schedule. Rules compile the daily and select the entries for weekly and monthly issues. A model can write the longer issues’ overviews and section introductions. The website, RSS, API and MCP read through the same publication layer.

## How Top Picks are selected

**Relevance first, then scoring.** Screening stops items marked `BLOCK`. Items marked `PASS` or `UNKNOWN` move forward. The scoring prompt asks the model for integer ratings from 0 to 10 for significance, new information, strength of evidence, relevance to readers and practical utility. Weights vary by content type and yield a score from 0 to 100. [Screening prompt](industry/prompts/prefilter.md) · [Scoring dimensions and weights](industry/prompts/selection-score.md)

| Source tier | Base cutoff |
| --- | ---: |
| `T1` Official first-party source | 60 |
| `T1_5` Official account or quasi-official creator | 65 |
| `T2` Media or individual | 76 |

A source class can raise the cutoff. Ecosystem and infrastructure sources have a floor of **70**, and benchmarks and leaderboards have a floor of **76**. Tiers with a cutoff are eligible for scoring. A first score **at most 12 points** from the effective cutoff triggers a second independent score. The scores are averaged, and the displayed score is rounded down. Outside that band, the first score decides. An item at or above the cutoff is a candidate for Top Picks. [Cutoff configuration](industry/selection.ts) · [Scoring implementation](packages/backend/src/editorial/analyze.ts)

**Grouping and the new-information check come next.** Reports about the same occurrence can share a single group. RSS and the public API use one representative report per pick, with priority given to official first-party reporting. A separate write-up that repeats already-covered news can stay in All news. Candidates whose identity or contribution is still unclear wait for grouping to finish. [Selection deduplication](packages/backend/src/events/selection-value.ts) · [Selection and calibration](docs/selection.md)

**Fictional example.** The official FirleafDB blog announces version 2.0 and publishes a guide to its new incremental backups. The post passes relevance screening. As a `T1` infrastructure source, it has a cutoff of 70. Under the software-release weights, first-pass ratings of 7, 7, 9, 5 and 7 give it 68 and trigger a second score. A second score of 74 brings the average to 71. Grouping confirms a new release with information the picks have yet to cover, so the original post earns a spot. Later eligible coverage of that release can join the same group.

## How trending heat works

**Heat is calculated per story and per independent participant.** Identifiable community authors are deduplicated by platform and account. Other channels are counted by signal group, organization or source. Each participant contributes its latest piece of evidence in the last **48 hours**, using the original publication time when available. A participant with both editorial coverage and a direct signal receives the editorial weight. Isolated sources and withdrawn evidence are excluded.

If that evidence is `h` hours old, its decay factor is `d = 0.5^(h / 24)`. The contribution halves every **24 hours**.

| Participation | Raw heat contribution |
| --- | --- |
| Editorial source, such as an official announcement or a media report | `2.5 × d` per participant |
| Direct discussion signal, such as an X account matched to the story | `1.0 × d` per participant |
| Community discussion, such as Hacker News or Lobsters | Community authors share one logarithmic term. If `S` is the sum of their decay factors, the contribution is `3 × ln(1 + 0.20 × S)`. Multiply it by 1.10 for two communities or 1.20 for three or more. |

**The leaderboard index.** Add the three contributions, multiply by 10 and round to one decimal place. The headline values on the leaderboard and story page are whole numbers. The board sorts by raw heat and shows up to 10 stories. Each needs **at least two independent participants**, including an editorial source, and a report that can be listed publicly. The worker checks the ranking every five minutes and records heat samples hourly. [Heat and ranking implementation](packages/backend/src/events/hot.ts) · [Worker schedule](apps/worker/src/schedules.ts)

**Trend.** The worker recomputes the index now and **six hours earlier**. A participant is excluded from that comparison if any of their sources is behind on collection or was added after the earlier window opened. With a positive earlier value, the change is `(current − earlier) / earlier`. Changes above +10% or below −10% are marked up or down. Everything in between is steady. A zero earlier index across all participants is marked **New**. Earlier heat with no comparable baseline is marked **Not comparable**.

The board also tags stories first reported less than six hours ago as **Just in**. A story is **Surging** if at least three participants first appeared in the current window within the past six hours, and they make up at least half the total. Otherwise, a comparable rise above 15% earns **Heating up**.

**Leaderboard sparklines.** These prefer complete hourly samples from the past 24 hours. When a contributing source falls behind, a sample can be marked incomplete. Recent samples can be recomputed after collection catches up. With fewer than two complete samples, the sparkline falls back to the available observations and draws a dashed line. It needs at least two samples to draw a line. Hours without a record leave gaps. [Leaderboard samples](packages/backend/src/publication/stories.ts)

**Current heat on a story page comes from the leaderboard.** A ranked story’s position and current heat come from the same published ranking. The chart shows up to seven days, using complete hours recalculated for a consistent set of participants. Missing hours break the line, and the chart waits for at least three samples. The peak and 24-hour change also use hourly samples, so the latest point can differ from the current reading. The 24-hour change needs a positive sample exactly 24 hours before the latest one. It shows a dash when a comparable value is unavailable. An unranked story with enough data for a chart shows **Latest sample**. [Story chart](apps/web/app/features/story/HeatChart.tsx)

[![A public story’s heat panel on MyHOT showing current heat, the historical peak, 24-hour change and gaps in hourly observations](assets/readme/story-heat.webp)](https://myhot.xyz/story/27492c37-0451-4b6e-bea8-e922bb5756f3#event-heat)

## What MyHOT adds

- **English-first publishing with Chinese localization in the background.** The worker writes English copy directly from the source material. English copy can go live as soon as it is ready, and Chinese copy follows on its own schedule. Both editions share item IDs and story membership. [Bilingual publication](packages/backend/src/publication/reader-copy.ts)
- **More ways to browse computing news.** Software releases, installable skills and security advisories have their own primary categories. Readers can filter across categories and follow topics by company, field or content type. [Taxonomy](industry/taxonomy.ts) · [Topic catalog](industry/topics.json)
- **Independent community discussion.** Hacker News, Lobsters, Lemmy, V2EX, Bluesky and Mastodon can supply heat signals for existing stories. Exact matching can attach discussions without a model call. [Community sources](docs/sources.md#社区讨论与公共平台-api)
- **Optional collectors and model routes.** X collection is off by default. Set `TWITTER_SOURCE_ENABLED=true`, import accounts and configure an authorized Weir or Bright Data provider to use it. With `AI_ROUTING_ENABLED=true` and provider configuration, the worker can route across free tiers from OpenRouter, Gemini and Groq, with Cloudflare available for translation. The routes use request receipts and quota controls. [X collection](docs/twitter-sources.md) · [Model routing](docs/ai-routing.md)

## Repository layout

| Directory | Responsibility |
| --- | --- |
| [`apps/web/`](apps/web/) | Server-rendered React Router pages for readers and administrators. Web reads from the API over HTTP. |
| [`apps/api/`](apps/api/) | Fastify serves web data, RSS, the public API, MCP and admin endpoints. Compose runs image handling and share cards in a separate media process. |
| [`apps/worker/`](apps/worker/) | Runs collection, model calls, grouping, heat and briefing jobs through pg-boss. |
| `packages/` | [`backend/`](packages/backend/) contains the backend logic and shared publication layer. [`contracts/`](packages/contracts/) defines types and interfaces used across processes. |
| `database/` | [`migrations/`](database/migrations/) defines the PostgreSQL schema. The database holds source material, stories, issues, published records and job state. |
| [`industry/`](industry/) | Taxonomy, sources, prompts and cutoffs. |
| [`site/`](site/) | Brand, site copy, edition schedule and model configuration for each step. |
| [`modules/`](modules/) | Hooks for site-specific modules. The current branch registers no additional modules. |
| [`scripts/`](scripts/) | Setup, source imports, migrations, evaluation and smoke checks. |

## Run locally

Install Docker with Compose and Node.js **24.22.1 or later**. Generate the local configuration from the repository root.

```bash
node scripts/init-env.ts
```

In the generated `.env`, set `LLM_API_KEY` for the default DeepSeek configuration. To use another OpenAI-compatible provider, set `LLM_BASE_URL`, `LLM_MODEL` and the provider options as shown in the example. For a UI-only run, set both `COLLECT_ENABLED` and `MODEL_CALLS_ENABLED` to `false`. If `.env` already exists, use that file. [Example configuration](.env.example)

```bash
docker compose up -d --build
```

Compose starts PostgreSQL 17, applies migrations and seeds demo sources. Open the [English home page](http://localhost:3000) or the [Chinese home page](http://localhost:3000/zh). Sign in to the local admin at `/admin` with the generated `ADMIN_PASSWORD`. Automatic publication needs collection and model calls enabled, with working sources and a model configuration. Source permissions, including `site_fulltext` and `syndicate_fulltext`, control full text on the site and in RSS.

| Documentation | Covers |
| --- | --- |
| [Deployment](docs/deploy.md) | Running without Docker, domains and HTTPS, upgrades and backups. |
| [Sources](docs/sources.md) | Source types, collection, editorial and heat roles, full-text permissions and external ingestion. Ingestion requires `INGEST_TOKEN` and enabled collection. |
| [Selection and calibration](docs/selection.md) · [Story grouping](docs/grouping.md) | Updating selection rules, evaluating against labeled examples and checking story relationships. |
| [Architecture and tests](docs/architecture.md) · [OpenAPI](https://myhot.xyz/openapi-v1.json) | Process boundaries, the publication layer, test commands and the public interface specification. |

## Upstream and licensing

MyHOT builds on AIHOT. Thanks to 数字生命卡兹克 for the original framework for collection, curation, grouping, briefings and publishing. [KKKKhazix/AIHOT](https://github.com/KKKKhazix/AIHOT)

The code is available under the MIT License and retains the upstream copyright notice. The upstream project reserves its name and logo rights. Noto Sans and Noto Sans SC use the SIL Open Font License 1.1. Third-party marks and source content retain their respective terms and ownership. [LICENSE](LICENSE) · [NOTICE](NOTICE)
