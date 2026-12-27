<p align="center">
  <img src="assets/readme/en/cover.svg" width="100%" alt="MyHOT">
</p>

<p align="center">
  <strong>AI &amp; computing, story by story</strong><br>
  <strong>English</strong>&nbsp; · &nbsp;<a href="docs/readme/README_zh.md" lang="zh-CN">简体中文</a>
</p>

[MyHOT](https://myhot.xyz/) brings together AI and computing news in English and Chinese. **Top Picks** highlights developments worth reading about today. **Trending** shows which stories are drawing attention from independent sources. Open a story to follow it from the first announcement through independent tests, with links to the original reporting.

## Why MyHOT exists

By the time you’ve learned a new technology, AI tools may already handle some of the work you set out to do. A demo can show a coding assistant writing a function. How well does it handle the constraints of a codebase with years of history? Does it introduce regressions? Which decisions still need a person to weigh in?

MyHOT follows AI and computing news every day, bringing release notes, independent tests and user reports together. That evidence helps readers decide which tools to try now and which skills to build over time.

## Following a story

Imagine a database called FirleafDB. Version 2.0 adds incremental backups. The project publishes instructions at 10:30, and a news outlet covers the release at 11:00. The next day, an independent team runs restore tests and finds a limitation that affects one configuration.

<p align="center">
  <img src="assets/readme/en/story.svg" width="672" alt="Fictional example. The announcement and press coverage describe the same 2.0 release. Restore tests on day two add a new development to that story.">
</p>

**Top Picks** can group the qualifying reports on the release together. **The story page** treats the release and the tests as separate developments and keeps each report’s source, date and original link in the timeline. **Trending** counts the same publisher once, even if it runs several articles. A new independent source adds another participant.

### Where to start

The table uses English paths. For the [Chinese site](https://myhot.xyz/zh), prefix each path with `/zh`, as in `/zh/hot`. Switch languages from **More** in the desktop sidebar or the mobile tab bar. Legacy `/en` URLs permanently redirect to the corresponding English pages.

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

MyHOT builds on [KKKKhazix/AIHOT](https://github.com/KKKKhazix/AIHOT). Thanks to the original author for the framework that collects, selects, groups and publishes news.

- **Independent publishing for each language.** The worker writes English copy directly from the source material. It can go live as soon as it meets the publication rules. Chinese headlines, summaries and recommendations follow in batches. Both editions share article IDs, scores, story membership and withdrawal rules. Their home pages can differ while copy is pending.
- **Broader coverage of computing.** Software releases, installable skills and security advisories join models, products, industry news, papers, tutorials and opinion as primary categories. Categories describe what happened. Domain tags describe the fields involved. A database release can sit in Software and carry both Databases & Data Engineering and Open Source tags.
- **Community discussion tied to reporting.** Hacker News, Lobsters, Lemmy, V2EX, Bluesky and Mastodon can supply discussion signals. When a link exactly matches the source of a report, the discussion can be attached without a model call. Discussion-only signals contribute to heat.
- **Priority for incoming news.** When free-tier quotas run low, the optional multi-provider router can defer automatic article translations and Chinese copy for older items. This keeps more capacity available for new reports.

## From source to publication

<p align="center">
  <img src="assets/readme/en/pipeline.svg" width="672" alt="Collect and deduplicate, screen, score and rescore when needed, extract facts, write, group and publish. Articles, rankings and briefings share one public read layer.">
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
  <img src="assets/readme/en/heat.svg" width="672" alt="Fictional heat data. A gap at 08:00 breaks the line. The latest hourly sample is 37 at 10:00. The board and current story reading both show 59 at 10:30.">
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
| `modules/` | Site-specific extensions for worker alerts and optional backend error reporting. |
| `scripts/` | Setup, imports, migrations, evaluation and validation. |
| `docs/` | Deployment, source configuration, algorithms and evaluation methods. |

### Configuration and implementation references

To tune selection, review the [scoring weights](industry/prompts/selection-score.md) and [cutoffs](industry/selection.ts), then [calibrate with labeled samples](docs/selection.md). To trace a story, see the [grouping rules](docs/grouping.md) and [heat calculation](packages/backend/src/events/hot.ts).

The [deployment guide](docs/deploy.md) covers HTTPS, upgrades and backups. The [operations runbook](docs/runbook.md) covers monitoring, incident response and recovery. The [source guide](docs/sources.md) lists collection fields and publishing permissions. The [OpenAPI specification](https://myhot.xyz/openapi-v1.json) describes the full request and response schemas.

## Copyright and licensing

MyHOT is developed and maintained by [Areca293](https://github.com/Areca293).

The code is available under the [MIT License](LICENSE). See the license file for the full copyright notice. Noto Sans and Noto Sans SC use the SIL Open Font License 1.1. Third-party marks belong to their owners, and publishers retain rights to their content. See [NOTICE](NOTICE) for sources and licensing details.
