// Failure modes, fixed before changing public loaders or prefetch:
// - returning to a page that was already open still needs the network;
// - query variants mix content/SEO, or restores lose their anchor;
// - hovering downloads pages, a press no longer loads data or its click asks again, scroll-through touches
//   download it, or a failed prefetch breaks the current page;
// - visits renew deadlines, expired/errors stay cached, or refresh stops working;
// - Agent tabs choose an invalid panel or leave canonical/history behind;
// - search downloads two whole pages, requests before opening, or never retries/updates suggestions.
// Reader work failures fixed before changing enhancement and return-position code:
// - offscreen code downloads/runs immediately, visible code stays plain, or raw copying changes;
// - tiny/linked pictures become zoom buttons, or language changes keep old handlers;
// - a deep return loses its anchor, or folded dates confuse the anchor search.
// Report kinds share one route module (routes/report-latest.tsx); fixed before changing what it keeps across kinds:
// - a month opened on one kind shows up on the next as its own list, or the page falls to the error boundary.
import assert from "node:assert/strict";
import { before, after, test } from "node:test";
import { chromium, webkit, expect, type Browser, type Page } from "@playwright/test";
import { ENGLISH } from "@aihot/contracts/english";
import { parsePoolTab, POOL_FIELDS } from "@aihot/contracts/pool-filters";
import { ITEM_COPY } from "@aihot/site";
import type { ReportDetail } from "@aihot/contracts/reports";
import type { HotEntryView, MediaView, StoryDetail } from "@aihot/contracts/site";
import { FIXTURE_AT as at, fakeApi, feedItem, itemDetail, startWebServer, visit, type WebServer } from "./web-server.ts";

const item = feedItem({id:'navigation-fixture',title:'性能检查文章'});
const sourceIcon = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16'%3E%3Crect width='16' height='16' fill='teal'/%3E%3C/svg%3E";
const mediaCard = { ...item, title: "Illustrated release",
  media: [{ url: sourceIcon, kind: "image" as const, width: 16, height: 16, alt: "Chart", poster: null }] };
const videoCard = { ...item, id: "video-release", title: "Video release",
  media: [{ url: sourceIcon, kind: "video" as const, width: 16, height: 16, alt: "Demo video", poster: sourceIcon }] };
const preview = (file: string, alt: string): MediaView =>
  ({ url: `/media-fixture/${file}.svg`, alt, kind: "image", width: 320, height: 180, poster: null });
const failedMedia = preview("missing", "坏图");
const runnerHistory = [120, 115, 113].map((heat, i) => ({
  hour: new Date(Date.parse(at) - (2 - i) * 3600_000).toISOString(),
  heat,
  participants: 2,
}));
const runner: HotEntryView = {
  rank: 2, story: { publicId: "heat-runner", title: "测试事件热度" }, heat: 110, trend: "flat", trendPct: 0,
  badges: [], participantCount: 2, sourceCount: 1, sourceNames: ["Fixture"], participants: [], spark: [120, 115, 113],
  heatHistory: runnerHistory, summary: null, latest: null, cover: null,
};
const runnerDetail: StoryDetail = {
  ...runner.story, status: "active", reportCount: 1, sourceCount: 1, firstReportAt: at, latestAt: at,
  digest: null, digestUpdatedAt: null, summary: null, excerpt: null, latest: null, latestReport: null,
  whyHot: { participants48h: 2, newParticipants6h: 0, recentReports24h: 1, observationComplete: true, rank: 2, rankingHeat: { heat: 110, computedAt: at } },
  developments: [], officialReports: [], timeline: [], related: [], topics: [], mentions: [],
  heat: [
    { hour: "2026-10-03T03:00:00.000Z", heat: 130, participants: 2 },
    ...runnerHistory,
  ],
  heatHistory: [
    { hour: "2026-10-03T03:00:00.000Z", heat: 130, participants: 2 },
    ...runnerHistory,
  ],
};
const validMedia = [preview("first", "第一张"), preview("second", "第二张")];
const mixedMediaCard = feedItem({
  id: "mixed-media", title: "部分配图失效",
  media: [failedMedia, ...validMedia, preview("slow", "稍后失效"), preview("fifth", "第五张")],
});
const failedMediaCard = feedItem({ id: "failed-media", title: "配图全部失效", media: [failedMedia] });
const legacyCard = (id: string, title: string) => {
  const url = `/media-fixture/${id}.svg`;
  const publishedAt = "2024-05-15T08:00:00.000Z";
  return feedItem({
    id, title, publishedAt, timelineAt: publishedAt,
    media: [{
      kind: "image", url, fullUrl: url, srcSet: `${url}?preview 336w, ${url} 720w`,
      width: null, height: null, alt: null, poster: null,
    }],
  });
};
const detail = itemDetail({id:item.id,title:item.title,originalTitle:'Fixture article'});
const topic = {
  slug: "openai", name: "OpenAI", group: "company", groupName: "公司", definition: "Fixture",
  brand: null, total: 2, poolTotal: 2, recent: 2, indexable: true, latest: null,
};
const codeSource='import json\n\nwith open("data.json") as file:\n    data = json.load(file)\n\nfor record in data:\n    print(record["title"])\n';
const readerBody=Array.from({length:30},(_,i)=>`<p>阅读段落 ${i}：先阅读文章，再查看后面的代码和图片。正文保持可读，图片和代码在需要时增强。</p>`).join('')
  +`<pre><code>${codeSource}</code></pre><pre><code>x = 1</code></pre>`
  +Array.from({length:12},(_,i)=>`<img src="/reader-image/${i}.svg" alt="正文配图 ${i}" width="640" height="360" loading="lazy">`).join('')
  +'<video controls muted preload="none" poster="/reader-image/poster.svg?mode=reading" src="/reader-image/cold.mp4" data-full-sig="fixture" aria-label="示范动图"></video>'
  +'<img src="/reader-image/tiny.svg" alt="小图标" width="16" height="16" loading="lazy"><a href="https://example.org"><img src="/reader-image/linked.svg" alt="链接图片" width="640" height="360" loading="lazy"></a>';
const report = (kind:'daily'|'weekly'|'monthly'): ReportDetail => ({kind,key:kind==='daily'?'2026-10-04':kind==='weekly'?'2026-W40':'2026-10',issueNumber:1,title:'Fixture '+kind,generatedAt:at,lead:{title:'Fixture '+kind,leadParagraph:'Fixture report'},leadItemId:null,overview:null,highlights:[],sections:[],flashes:[],cover:null,metrics:{},readingMinutes:1,prev:null,next:null,mentions:[]});
const hits: string[] = [];
let suggestionsVersion=1;
let failing='';
let ttl=60;
let web:WebServer;
let origin:string;
let chrome:Browser;
let safari:Browser;
const api=fakeApi((url,res,req)=>{
  const p=url.pathname;
  if ((p === "/api/site/zh/timeline" || p === "/api/site/timeline") && url.searchParams.get("tag") === "media-card") {
    return {
      filters: { channel: "all", category: null, tag: "media-card" },
      cards: [
        { key: mediaCard.id, anchorAt: at, item: mediaCard, group: null },
        { key: videoCard.id, anchorAt: at, item: videoCard, group: null },
        { key: "text-only", anchorAt: at, item: { ...item, id: "text-only", title: "Text-only release" }, group: null },
      ],
      nextCursor: null, hot: null, dayCountAnchors: { "2026-10-04": [Date.parse(at), Date.parse(at), Date.parse(at)] },
    };
  }
  if ((p === "/api/site/zh/pool" || p === "/api/site/pool") && url.searchParams.get("q") === "media-card") {
    return { filters: { channel: "all", category: null, tag: null, q: "media-card", tab: "time" },
      items: [mediaCard, { ...item, id: "text-only", title: "Text-only release" }, failedMediaCard, mixedMediaCard],
      page: 1, pageCount: 1, total: 2, freshness: at };
  }
  if (p === "/api/site/zh/pool" && url.searchParams.get("q") === "legacy-media") {
    return {
      filters: { channel: "all", category: null, tag: null, q: "legacy-media", tab: "time" },
      items: [legacyCard("slow", "旧文章坏图"), legacyCard("slow-ok", "旧文章好图")],
      page: 1, pageCount: 1, total: 2, freshness: at,
    };
  }
  if (["/api/site/zh/items/partial-gallery", "/api/site/zh/items/failed-gallery", "/api/site/zh/items/video-gallery"].includes(p)) {
    const partial = p.endsWith("/partial-gallery");
    const video = p.endsWith("/video-gallery");
    const postUrl = `${url.origin}/post`;
    return itemDetail({
      id: p.split("/").at(-1)!, title: "画廊与引用检查", channel: "x", links: { original: postUrl },
      x: {
        authorName: "Fixture", handle: "fixture", avatarUrl: null, article: true,
        media: video ? [{ ...failedMedia, kind: "video", poster: "/media-fixture/poster.svg" }]
          : partial ? [failedMedia, validMedia[0]!] : [failedMedia],
        quoted: partial ? {
          authorName: "Quoted", handle: "quoted", url: postUrl, translationHtml: null,
          html: '<p>保留引用正文。</p><figure><img src="/media-fixture/missing.svg" alt="引用坏图"><figcaption>引用图注</figcaption></figure>',
        } : null,
      },
    });
  }
  if (p === "/api/site/zh/items/failed-body-images") {
    const html = '<figure id="failed-figure"><picture><source srcset="/media-fixture/missing.svg"><img src="/media-fixture/missing.svg" alt="正文坏图"></picture><figcaption>坏图图注</figcaption></figure>'
      + '<p id="failed-paragraph"><a href="#article"><img src="/media-fixture/slow.svg" alt="正文稍后失效"></a></p>'
      + '<p>保留正文和同段图片。<img src="/media-fixture/missing.svg" alt="同段坏图"><img src="/media-fixture/first.svg" alt="正文第一张"></p>'
      + '<figure><img src="/media-fixture/missing.svg" alt="同图组坏图"><img src="/media-fixture/second.svg" alt="正文第二张"><figcaption>保留图注</figcaption></figure>'
      + '<table><tr><td>保留表格</td></tr></table><pre><code>print(42)</code></pre>';
    return itemDetail({
      id: "failed-body-images", title: "正文配图检查",
      body: { zh: html, original: null, zhKind: "original", complete: true },
    });
  }
  if (p === "/api/site/timeline") return {
    filters: { channel: "all", category: url.searchParams.get("category"), tag: null },
    cards: [
      { key: item.id, anchorAt: at, item: { ...item, title: "English fixture headline", summary: "English fixture summary", reason: null,
        source: { name: "Fixture", iconUrl: sourceIcon } }, group: null },
      { key: "x-avatar", anchorAt: at, item: feedItem({ id: "x-avatar", title: "X fixture headline", summary: "X fixture summary", reason: null,
        channel: "x", xSource: { handle: "FixtureAuthor", avatarUrl: sourceIcon } }), group: null },
    ],
    nextCursor: null, hot: null, dayCountAnchors: { "2026-10-04": Array(1).fill(Date.parse(at)) },
  };
  if (p === "/api/site/pool" && url.searchParams.get("q") !== "OpenAI") {
    const q = url.searchParams.get("q");
    const items = q === "fixture" ? [{ ...item, title: "English fixture headline", summary: "English fixture summary", reason: null }] : [];
    return { filters: { channel: "all", category: null, tag: null, q, tab: "time" }, items, page: 1, pageCount: 1, total: items.length, freshness: at };
  }
  if (p === "/api/site/items/pending-summary") return {
    ...detail, id: "pending-summary", title: "Original-only headline", summary: null, reason: null,
    body: null, bodyLanguage: "original", hasTranslation: false,
  };
  if (p === "/api/site/items/navigation-fixture") return {
    ...detail, title: "English fixture headline", summary: "English fixture summary", reason: null,
    body: { zh: null, original: '<h2 id="details">English fixture section</h2>', zhKind: null, complete: true },
    bodyLanguage: "original", hasTranslation: false,
  };
  if(p==='/api/site/track')return;
  hits.push(req.url!);
  if(p===failing){res.statusCode=503;return {code:'unavailable'};}
  if(p==='/api/site/zh/search/suggestions'||p==='/api/site/search/suggestions')return {
    topics:[{slug:'openai',name:'OpenAI',group:'company',aliases:['OpenAI Foundation']},{slug:'cursor',name:'Cursor',group:'company',aliases:['Grok Build']}],
    hot:[{rank:1,title:'建议版本 '+suggestionsVersion,to:p.includes('/zh/')?'/zh/story/fixture':'/story/fixture'}],
  };
  if(p==='/api/site/zh/topics'||p==='/api/site/topics')return {groups:[],topics:[{slug:'openai',name:'OpenAI',group:'company',definition:'Fixture',brand:null,total:0,recent:0,indexable:false,latest:null}]};
  if (p === "/api/site/zh/topics/openai" || p === "/api/site/topics/openai") {
    const page = Number(url.searchParams.get("page") || 1);
    return { topic, modules: {}, items: [item], tagTopics: {}, page, pageCount: 2, pageSize: 1 };
  }
  if(p==='/api/site/zh/hot')return {computedAt:at,windowHours:48,entries:[{rank:1,story:{publicId:'fixture',title:'建议版本 '+suggestionsVersion},heat:115,trend:'flat',trendPct:0,badges:[],participantCount:0,sourceCount:0,sourceNames:[],participants:[],spark:[100, 105],heatHistory:[{hour:'2026-10-04T06:00:00.000Z',heat:100,participants:1},{hour:'2026-10-04T07:00:00.000Z',heat:105,participants:1}],summary:null,latest:null,cover:failedMedia}, runner]};
  if (p === "/api/site/zh/stories/heat-runner") return runnerDetail;
  if(p==='/api/site/zh/timeline'){
    res.setHeader('X-Accel-Expires','@'+(Math.floor(Date.now()/1000)+ttl));
    const category=url.searchParams.get('category');
    const shown={...item,title:category?'分类 '+category:'性能检查文章'};
    if(url.searchParams.get('tag')==='long-reading'){
      const cards=Array.from({length:180},(_,i)=>({key:'long-'+i,anchorAt:i<60?at:'2026-10-03T08:00:00.000Z',item:{...item,id:'long-'+i,title:'长列表文章 '+i,summary:'用于核实深处阅读返回的固定摘要。'.repeat(3)},group:null}));
      return {filters:{channel:'all',category:null,tag:'long-reading'},cards,nextCursor:null,hot:null,dayCountAnchors: {'2026-10-04':Array(60).fill(Date.parse(at)),'2026-10-03':Array(120).fill(Date.parse(at))}};
    }
    return {filters:{channel:'all',category,tag:null},cards:[{key:shown.id,anchorAt:at,item:shown,group:null}],nextCursor:null,hot:null,dayCountAnchors: {'2026-10-04':Array(1).fill(Date.parse(at))}};
  }
  if(p==='/api/site/zh/pool'||p==='/api/site/pool'){
    const filters = { channel: 'all', category: null, tag: null, q: url.searchParams.get('q'), ...parsePoolTab(url.searchParams.get('tab')) };
    if(url.searchParams.get('q')==='OpenAI'){
      const latest=feedItem({id:'latest',title:'Latest'});
      const first=feedItem({id:'first',title:'First',timelineAt:'2026-09-05T07:00:00Z'});
      const second=feedItem({id:'second',title:'Second',timelineAt:'2026-09-05T06:00:00Z'});
      const items=filters.tab==='relevance'?[first,latest,second]:[latest,first,second];
      return {filters,items,page:1,pageCount:1,total:3,freshness:at};
    }
    const page=Number(url.searchParams.get('page')||1);
    return {filters,items:[{...item,id:page===1?item.id:'next-'+page,title:'全部第 '+page+' 页'}],page,pageCount:3,total:3,freshness:at};
  }
  if(p==='/api/site/zh/items/navigation-fixture')return detail;
  if(p==='/api/site/zh/items/navigation-fixture/original')return {...detail,body:{zh:null,original:'<p>Original fixture</p>',zhKind:null,complete:true},bodyLanguage:'original'};
  if(p==='/api/site/zh/items/reader-fixture' || p==='/api/site/zh/items/reader-fixture/original'){
    const original=p.endsWith('/original') || url.searchParams.get('body')==='original';
    return itemDetail({id:'reader-fixture',title:'阅读增强检查',bodyLanguage:original?'original':'zh',
      body:{zh:original?null:'<p>已保存的中文译文</p>',original:original?readerBody:null,zhKind:'translation',complete:true}});
  }
  if(p.startsWith('/api/site/zh/items/long-'))return {...detail,id:p.split('/').at(-1),title:'长列表详情'};
  // reportNavigation (packages/backend/src/publication/reports.ts:838) titles the current month, the newest
  // three and the neighbours; an older month arrives as keys only and its titles are fetched when opened.
  const dailyIndex=[{key:'2026-10-04',issueNumber:1,title:'日报 10月4日'},{key:'2026-10-03',issueNumber:2,title:'日报 10月3日'},
    {key:'2026-10-02',issueNumber:3,title:'日报 10月2日'},{key:'2026-09-30',issueNumber:4}];
  if(p==='/api/site/zh/reports/daily/months/2026-09')return {items:[{key:'2026-09-30',issueNumber:4,title:'九月三十日的标题'}]};
  const kind=p.match(/^\/api\/site(?:\/zh)?\/reports\/(daily|weekly|monthly)\/latest-page$/)?.[1] as 'daily'|'weekly'|'monthly'|undefined;
  if(kind){
    const r=report(kind);
    if (kind === "daily" && p.includes("/zh/")) {
      r.cover = { ...failedMedia, caption: "封面图注" };
      r.flashes = [{
        itemId: null, title: "简讯样本", summary: null, sourceName: "Fixture", sourceUrl: "/zh",
        sourceIconUrl: null, firstParty: false, publishedAt: at, available: true,
      }];
    }
    return {report:r,index:kind==='daily'&&p.includes("/zh/")?dailyIndex:[{key:r.key,issueNumber:1,title:r.title}]};
  }
});

before(async()=>{
  // Started together; whatever started is stopped in after() even when another one failed.
  const started=await Promise.allSettled([
    startWebServer(api).then(w=>{web=w;origin=w.origin;}),
    chromium.launch({channel:'chromium'}).then(b=>{chrome=b;}),
    webkit.launch().then(b=>{safari=b;}),
  ]);
  for(const result of started)if(result.status==='rejected')throw result.reason;
});
after(async()=>{
  await chrome?.close();await safari?.close();
  await web?.stop();
});

test("WebKit can open a topic directly and turn to its archive without reloading the site", async () => {
  for (const prefix of ENGLISH ? ["", "/zh"] : [""]) {
    const page = await safari.newPage();
    try {
      const path = prefix + "/topics/openai";
      const errors: string[] = [];
      page.on("pageerror", error => errors.push(error.message));
      page.on("console", message => {
        if (message.type() === "error" && /TypeError|ReferenceError/.test(message.text())) errors.push(message.text());
      });
      await visit(page, origin + path);
      await expect(page).toHaveTitle(/OpenAI/);
      await expect(page.getByRole("heading", { level: 1, name: /OpenAI/ })).toBeVisible();
      const archive = page.locator(`main a[href="${path}/page/2"]`).first();
      const navigation = page.waitForResponse(response => new URL(response.url()).pathname === path + "/page/2.data");
      await archive.click();
      assert.equal((await navigation).status(), 200);
      await expect(page).toHaveTitle(prefix ? /第 2 页/ : /Page 2/);
      await expect(page.getByRole("link", { name: item.title, exact: true }).first()).toBeVisible();
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  }
});

// One engine per behaviour: WebKit for what phone readers do (iPhone Safari), Chromium for desktop-only
// pointer behaviour such as hover and mouse presses. The router and caches are the same code in both.
test('SSR list and visited query variants return offline without another read',async()=>{
  const context=await safari.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,reducedMotion:'reduce'});
  const page=await context.newPage();
  const releaseDetail=Promise.withResolvers<void>();
  const home=origin+'/zh';
  const models=home+'?category=ai-models';
  const offlineReads: string[]=[];
  let offline=false;
  page.on('request',request=>{
    if(offline && new URL(request.url()).pathname.endsWith('.data'))offlineReads.push(request.url());
  });
  const backOffline=async(url:string)=>{
    offline=true;
    await context.setOffline(true);
    // Exercise the page's same-document history, including its popstate handler in WebKit.
    await page.evaluate(()=>window.history.back());
    await expect(page).toHaveURL(url);
  };
  try{
    // Let the phone render the card preview before releasing its article response.
    await page.route('**/zh/items/navigation-fixture.data*',async route=>{
      await releaseDetail.promise;
      await route.continue();
    });
    await visit(page,home);
    await expect(page.getByRole('link',{name:'性能检查文章',exact:true})).toBeVisible();
    await page.getByRole('link',{name:'性能检查文章',exact:true}).tap();
    await expect(page.locator('article[aria-busy="true"]').getByRole('heading',{name:'性能检查文章'})).toBeVisible();
    const detailResponse=page.waitForResponse(response=>new URL(response.url()).pathname==='/zh/items/navigation-fixture.data');
    releaseDetail.resolve();
    assert.equal((await detailResponse).status(),200);
    await expect(page.getByText('固定正文',{exact:true})).toBeVisible();
    await backOffline(home);
    await expect(page.getByRole('link',{name:'性能检查文章',exact:true})).toBeVisible();
    await context.setOffline(false);
    offline=false;
    await page.getByRole('button',{name:/^筛选/}).tap();
    await page.getByRole('link',{name:'模型',exact:true}).tap();
    await expect(page).toHaveURL(models);
    await expect(page.getByRole('link',{name:'分类 ai-models',exact:true})).toBeVisible();
    await page.getByRole('button',{name:/^筛选/}).tap();
    await page.getByRole('link',{name:'产品',exact:true}).tap();
    await expect(page).toHaveURL(home+'?category=ai-products');
    await expect(page.getByRole('link',{name:'分类 ai-products',exact:true})).toBeVisible();
    await backOffline(models);
    await expect(page.getByRole('link',{name:'分类 ai-models',exact:true})).toBeVisible();
    await expect(page.locator('link[rel=canonical]')).toHaveAttribute('href',models);
    assert.deepEqual(offlineReads,[]);
  }finally{releaseDetail.resolve();await context.close();}
});

test('hover downloads nothing, a press fetches article data once for its click, touches that move do not, and failed prefetch does not replace the current page',async()=>{
  const context=await chrome.newContext();const page=await context.newPage();
  const press={button:0,pointerType:'mouse',isPrimary:true};
  try{
    await visit(page,origin+"/zh");
    const link=page.getByRole('link',{name:'性能检查文章',exact:true});
    const start=hits.length;
    // In one task, as a scroll moves within the hold that makes a still touch a press; two calls can be further apart.
    await link.evaluate(a=>{for(const type of ['touchstart','touchmove'])a.dispatchEvent(new TouchEvent(type,{bubbles:true,cancelable:true,composed:true}));});
    await page.clock.install();
    await link.hover();await page.clock.runFor(300);
    await page.getByRole('heading',{level:1}).click();
    assert.equal(hits.slice(start).filter(x=>x.startsWith('/api/site/zh/items/')).length,0);
    await link.click();await expect(page.getByText('固定正文',{exact:true})).toBeVisible();
    assert.equal(hits.slice(start).filter(x=>x.startsWith('/api/site/zh/items/')).length,1,'the click reuses the prefetch its press started');
    const fresh=await chrome.newContext();const freshPage=await fresh.newPage();
    try{
      await visit(freshPage,origin+"/zh");failing='/api/site/zh/items/navigation-fixture';
      const failed=freshPage.waitForResponse(r=>r.url().includes('/zh/items/navigation-fixture.data')&&r.status()===503);
      await freshPage.getByRole('link',{name:'性能检查文章',exact:true}).dispatchEvent('pointerdown',press);await failed;
      await expect(freshPage.getByRole('heading',{level:1})).toBeVisible();
    }finally{await fresh.close();}
  }finally{failing='';await context.close();}
});

test('readers can open an article from a homepage with a double slash and return to their filter', async () => {
  const context = await chrome.newContext();
  const page = await context.newPage();
  const home = origin + '//?category=ai-models';
  try {
    await visit(page, home);
    await expect(page).toHaveURL(home);
    const link = page.getByRole('link', { name: 'English fixture headline', exact: true });
    await link.hover();
    await page.mouse.down();
    await expect(link).toBeVisible();
    await page.mouse.up();
    await expect(page.getByText('English fixture section', { exact: true })).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(home);
    await expect(link).toBeVisible();
  } finally {
    await context.close();
  }
});

test('SSR all-pages and report kinds return offline with their own content',async()=>{
  const context=await chrome.newContext();const page=await context.newPage();
  try{
    await visit(page,origin+'/zh/all');
    await expect(page.getByRole('link',{name:'全部第 3 页',exact:true})).toBeVisible();
    await expect(page.getByRole('link',{name:'全部第 2 页',exact:true})).toBeVisible();
    await page.getByRole('link',{name:'全部第 1 页',exact:true}).click();
    await expect(page.getByText('固定正文',{exact:true})).toBeVisible();
    await context.setOffline(true);await page.goBack();
    await expect(page.getByRole('link',{name:'全部第 3 页',exact:true})).toBeVisible({timeout:1500});
    await expect(page.getByRole('link',{name:'全部第 1 页',exact:true})).toBeVisible({timeout:1500});
    await context.setOffline(false);await visit(page,origin+'/zh/daily');
    await page.getByRole('link',{name:'周报',exact:true}).click();
    await expect(page.locator('#report-start')).toContainText('周报');
    await context.setOffline(true);await page.getByRole('link',{name:'日报',exact:true}).click();
    await expect(page.locator('#report-start')).toContainText('日报',{timeout:1500});
  }finally{await context.close();}
});

// The titles an opened past month fetched stayed in a section the next kind reused (both archives group by
// YYYY-MM), so the weekly archive drew a daily date and the page became the error boundary. The sidebar
// exists only from side (1176px), and the switch must come after the titles are on screen: an earlier one
// aborts the fetch and writes nothing.
test('a past month opened on the daily archive does not travel to the weekly page',async()=>{
  const context=await chrome.newContext({viewport:{width:1280,height:800}});const page=await context.newPage();
  try{
    await visit(page,origin+'/zh/daily');
    await page.locator('summary').filter({hasText:'2026 年 9 月'}).click();
    await expect(page.getByText('九月三十日的标题',{exact:true})).toBeVisible();
    await page.getByRole('link',{name:'周报',exact:true}).click();
    // Before the fix this is the error boundary: "暂时无法加载" over a 500, with no masthead left at all.
    await expect(page.locator('#report-start')).toContainText('周报');
    // A fallback that simply stopped drawing a week's mark would pass the line above and still link a day;
    // the archive column must list the week itself.
    await expect(page.getByRole('navigation',{name:'周报历史'}).locator('a[href="/zh/weekly/2026-W40"]')).toBeVisible();
  }finally{await context.close();}
});

// Relevance splits September 5 into two runs. Switching back used to leave the first one above the latest result.
test('search sorting keeps each report exactly once when relevance splits a day',async()=>{
  const page=await chrome.newPage();
  try{
    for(const base of ENGLISH?['/zh/all','/all']:['/zh/all']){
      await visit(page,origin+base+'?q=OpenAI');
      const titles=page.locator('main article h3');
      await expect(titles).toHaveText(['Latest','First','Second']);
      await page.getByRole('link',{name:/^(按相关度|Most relevant)/}).click();
      await expect(titles).toHaveText(['First','Latest','Second']);
      await page.getByRole('link',{name:/^(按时间|Newest)/}).click();
      await expect(titles).toHaveText(['Latest','First','Second']);
    }
  }finally{await page.close();}
});

// A prefetch of the newly selected link must not be mistaken for an explicit refresh of that page.
// Disable HTTP reuse here: otherwise the browser cache can hide a lost document-level result.
test('a press on a selected link preserves visited data and the next revisit starts no data request',async()=>{
  const context=await chrome.newContext();const page=await context.newPage();
  await page.clock.install();
  const requests:string[]=[];
  await context.route('**/*.data*',route=>route.continue());
  page.on('request',request=>{if(request.url().includes('.data'))requests.push(request.url());});
  try{
    await visit(page,origin+"/zh");
    await page.getByRole('link',{name:'模型',exact:true}).click();
    await expect(page.getByRole('link',{name:'分类 ai-models',exact:true})).toBeVisible();
    await page.getByRole('link',{name:'模型',exact:true}).dispatchEvent('pointerdown',{button:0,pointerType:'mouse',isPrimary:true});
    await page.clock.runFor(150);
    await page.getByRole('link',{name:'产品',exact:true}).click();
    await expect(page.getByRole('link',{name:'分类 ai-products',exact:true})).toBeVisible();
    await page.getByRole('link',{name:'产品',exact:true}).dispatchEvent('pointerdown',{button:0,pointerType:'mouse',isPrimary:true});
    await page.clock.runFor(150);
    const before=requests.length;
    await page.getByRole('link',{name:'模型',exact:true}).click();
    await expect(page.getByRole('link',{name:'分类 ai-models',exact:true})).toBeVisible();
    assert.deepEqual(requests.slice(before),[],'neither prefetch nor navigation may evict and reload a still-valid visited page');
  }finally{await context.close();}
});

test('a revisit never renews the original deadline; an expired read shows an error and a reload asks again',async()=>{
  const context=await chrome.newContext();const page=await context.newPage();
  try{
    await page.clock.install();ttl=1;
    await visit(page,origin+"/zh");
    await page.getByRole('link',{name:'性能检查文章',exact:true}).click();await expect(page.getByText('固定正文',{exact:true})).toBeVisible();
    failing='/api/site/zh/timeline';
    await page.clock.runFor(1500);
    await page.goBack();await expect(page.getByRole('heading',{name:'暂时无法加载',exact:true})).toBeVisible();
    failing='';ttl=60;
    await page.reload();await expect(page.getByRole('link',{name:'性能检查文章',exact:true})).toBeVisible();
  }finally{ttl=60;failing='';await context.close();}
});

test('SSR freshness spent in an upstream cache is not renewed by HTML hydration',async()=>{
  const context=await chrome.newContext();const page=await context.newPage();
  try{
    ttl=0;await visit(page,origin+"/zh");
    await page.getByRole('link',{name:'性能检查文章',exact:true}).click();await expect(page.getByText('固定正文',{exact:true})).toBeVisible();
    const start=hits.length;ttl=60;
    await page.goBack();await expect(page.getByRole('link',{name:'性能检查文章',exact:true})).toBeVisible();
    assert.equal(hits.slice(start).filter(x=>x.startsWith('/api/site/zh/timeline')).length,1);
  }finally{ttl=60;await context.close();}
});

test('Agent tabs finish offline with matching canonical; invalid direct tabs and anchored links keep a panel',async()=>{
  const context=await chrome.newContext();const page=await context.newPage();
  try{
    await visit(page,origin+'/zh/agent');
    await context.setOffline(true);
    await page.getByRole('tablist',{name:'接入方式'}).getByRole('tab',{selected:true}).click();
    await expect(page.locator('#agent-panel')).not.toBeEmpty();
    for(const [tab,name] of [['mcp',/^MCP/],['rss',/^RSS/],['api',/^REST API/]] as const){
      const choice=page.getByRole('tab',{name});
      // The active track was exercised above; compare navigation through every remaining track.
      if(await choice.getAttribute('aria-selected')==='true')continue;
      const target=await choice.getAttribute('href');
      await choice.click();
      await expect(page).toHaveURL(origin+target,{timeout:1500});
      await expect(page.locator('link[rel=canonical]')).toHaveAttribute('href',origin+target);
      await expect(page.locator('#agent-panel')).toHaveAttribute('aria-labelledby','agent-tab-'+tab);
      await expect(page.locator('#agent-panel')).not.toBeEmpty();
    }
    await context.setOffline(false);
    await visit(page,origin+'/zh/agent?tab=unknown');
    await expect(page.getByRole('tab').first()).toHaveAttribute('aria-selected','true');
    await expect(page.locator('#agent-panel')).not.toBeEmpty();
    await visit(page,origin+'/zh/agent#agent-api-recovery');
    await expect(page.locator('#agent-api-recovery')).toBeVisible();
  }finally{await context.close();}
});

test('phone suggestions load only on opening, use one small read, retry failures and update on reopening',async()=>{
  const context=await safari.newContext({viewport:{width:390,height:844}});const page=await context.newPage();
  try{
    suggestionsVersion=1;await visit(page,origin+"/zh");
    assert.equal(hits.filter(x=>x==='/api/site/zh/search/suggestions').length,0);
    let start=hits.length;
    await page.getByRole('button',{name:'搜索',exact:true}).click();
    await expect(page.getByRole('link',{name:'1 建议版本 1',exact:true})).toBeVisible();
    assert.deepEqual(hits.slice(start),['/api/site/zh/search/suggestions']);
    await page.getByRole('button',{name:'取消',exact:true}).click();
    suggestionsVersion=2;start=hits.length;
    await page.getByRole('button',{name:'搜索',exact:true}).click();
    await expect(page.getByRole('link',{name:'1 建议版本 2',exact:true})).toBeVisible();
    assert.deepEqual(hits.slice(start),['/api/site/zh/search/suggestions']);
    await page.getByRole('button',{name:'取消',exact:true}).click();
    failing='/api/site/zh/search/suggestions';await page.getByRole('button',{name:'搜索',exact:true}).click();
    await expect(page.getByRole('link',{name:'1 建议版本 2',exact:true})).not.toBeVisible();
    await page.getByRole('button',{name:'取消',exact:true}).click();failing='';suggestionsVersion=3;
    await page.getByRole('button',{name:'搜索',exact:true}).click();
    await expect(page.getByRole('link',{name:'1 建议版本 3',exact:true})).toBeVisible();
  }finally{failing='';await context.close();}
});

test("news cards display and open original thumbnails on desktop and phone", async t => {
  for (const [prefix, width] of [["/zh", 390], ["", 1366]] as const) {
    const page = await chrome.newPage({ viewport: { width, height: 844 } });
    t.after(() => page.close());
    await visit(page, `${web.origin}${prefix}/all?q=media-card`);
    const card = page.getByRole("article").filter({ hasText: "Illustrated release" });
    await expect(card.getByRole("img", { name: "Chart" })).toBeInViewport();
    await expect(page.getByRole("article").filter({ hasText: "Text-only release" }).getByRole("img", { name: "Chart" })).toHaveCount(0);
    await card.getByRole("button", { name: /Chart/ }).click();
    await expect(page.getByRole("dialog", { name: prefix ? "图片" : "Image" })).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`${prefix}/all\\?q=media-card$`));

    await visit(page, `${web.origin}${prefix || ""}/?tag=media-card`);
    const topCard = page.getByRole("article").filter({ hasText: "Illustrated release" });
    await expect(topCard.getByRole("img", { name: "Chart" })).toBeInViewport();
    await expect(page.getByRole("article").filter({ hasText: "Video release" }).getByRole("img", { name: "Demo video" })).toBeInViewport();
    await expect(page.getByRole("article").filter({ hasText: "Text-only release" }).getByRole("img", { name: "Chart" })).toHaveCount(0);
  }
});

async function stubBrokenImages(page: Page) {
  const slow = Promise.withResolvers<void>();
  const scripts = Promise.withResolvers<void>();
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname.startsWith("/media-fixture/")) {
      if (/\/slow(?:-ok)?\.svg$/.test(url.pathname)) await slow.promise;
      if (/(?:missing|poster|slow)\.svg$/.test(url.pathname)) return route.fulfill({ status: 502, body: "Upstream image unavailable" });
      return route.fulfill({ contentType: "image/svg+xml", body: '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="teal"/></svg>' });
    }
    if (route.request().resourceType() === "script") await scripts.promise;
    return route.continue();
  });
  return { releaseScripts: () => scripts.resolve(), failSlowImage: () => slow.resolve() };
}

test("feed removes failed thumbnail rows and opens only the loaded, displayed images", async (t) => {
  const page = await chrome.newPage({ viewport: { width: 1366, height: 900 }, reducedMotion: "reduce" });
  const { releaseScripts, failSlowImage } = await stubBrokenImages(page);
  t.after(async () => { releaseScripts(); failSlowImage(); await page.close(); });
  await page.goto(origin + "/zh/all?q=media-card", { waitUntil: "commit" });
  const failed = page.getByRole("article").filter({ hasText: "配图全部失效" }).getByAltText("坏图");
  await expect.poll(() => failed.evaluate((img: HTMLImageElement) => img.complete && !img.naturalWidth)).toBe(true);
  const row = await failed.evaluateHandle((img) => img.closest("button")?.parentElement);
  releaseScripts();
  await expect.poll(() => row.evaluate((el) => el?.isConnected)).toBe(false);

  const card = page.getByRole("article").filter({ hasText: "部分配图失效" });
  const second = card.getByRole("button", { name: /第二张/ });
  await expect(card.getByAltText("稍后失效")).toBeAttached();
  await second.click();
  const viewer = page.getByRole("dialog", { name: "图片 2 / 2" });
  await expect(viewer.getByRole("img", { name: "第二张" })).toBeVisible();
  failSlowImage();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("dialog").getByRole("img", { name: "第一张" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(second).toBeFocused();
  await expect(card.getByAltText(/坏图|稍后失效|第五张/)).toHaveCount(0);
});

test("legacy thumbnails without dimensions stay collapsed while loading and reveal only successful images", async () => {
  for (const browser of [chrome, safari]) {
    const page = await browser.newPage({ viewport: { width: 1366, height: 900 }, reducedMotion: "reduce" });
    const { releaseScripts, failSlowImage: releaseImages } = await stubBrokenImages(page);
    try {
      const requested = Promise.all(["slow", "slow-ok"].map((id) =>
        page.waitForRequest((request) => new URL(request.url()).pathname === `/media-fixture/${id}.svg`, { timeout: 5000 })));
      releaseScripts();
      await page.goto(origin + "/zh/all?q=legacy-media", { waitUntil: "domcontentloaded" });
      await requested;
      const broken = page.getByRole("article").filter({ hasText: "旧文章坏图" });
      const valid = page.getByRole("article").filter({ hasText: "旧文章好图" });
      await expect(broken.locator("button:has(img)")).toBeAttached();
      await expect(broken.locator("button:has(img)")).toBeHidden();
      await expect(valid.locator("button:has(img)")).toBeHidden();
      releaseImages();
      await expect(broken.locator("button:has(img)")).toHaveCount(0);
      await expect(valid.locator("button:has(img)")).toBeVisible();
      await valid.getByRole("button", { name: "查看图片", exact: true }).click();
      await expect(page.getByRole("dialog", { name: "图片", exact: true })).toBeVisible();
    } finally {
      releaseImages();
      await page.close();
    }
  }
  const noScript = await chrome.newPage({ javaScriptEnabled: false });
  try {
    const { releaseScripts, failSlowImage: releaseImages } = await stubBrokenImages(noScript);
    releaseScripts();
    releaseImages();
    await noScript.goto(origin + "/zh/all?q=legacy-media");
    const valid = noScript.getByRole("article").filter({ hasText: "旧文章好图" }).locator('img[src="/media-fixture/slow-ok.svg"]');
    await expect(valid).toBeVisible();
    await expect.poll(() => valid.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
  } finally {
    await noScript.close();
  }
});

test("the detail gallery removes failed tiles and leaves a playable link after a poster fails", async (t) => {
  const page = await chrome.newPage({ reducedMotion: "reduce" });
  const { releaseScripts, failSlowImage } = await stubBrokenImages(page);
  t.after(async () => { releaseScripts(); failSlowImage(); await page.close(); });
  await page.goto(origin + "/zh/items/failed-gallery", { waitUntil: "commit" });
  const failed = page.getByAltText("坏图");
  await expect.poll(() => failed.evaluate((img: HTMLImageElement) => img.complete && !img.naturalWidth)).toBe(true);
  const grid = await failed.evaluateHandle((img) => img.closest("button")?.parentElement);
  releaseScripts();
  await expect.poll(() => grid.evaluate((el) => el?.isConnected)).toBe(false);

  await visit(page, origin + "/zh/items/partial-gallery");
  await expect(page.getByText("保留引用正文。")).toBeVisible();
  await expect(page.getByText("引用图注")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /坏图/ })).toHaveCount(0);
  await page.getByRole("button", { name: /查看大图.*第一张/ }).click();
  await expect(page.getByRole("dialog", { name: "图片", exact: true }).getByRole("img", { name: "第一张" })).toBeVisible();

  await visit(page, origin + "/zh/items/video-gallery");
  const video = page.getByRole("link", { name: "打开原推播放视频" });
  await expect(video).toBeVisible();
  await expect(video.locator("img")).toHaveCount(0);
  await expect(video).toHaveAttribute("href", /\/post$/);
});

test("body image failures remove empty wrappers and keep valid siblings and lightbox order", async (t) => {
  const page = await chrome.newPage({ reducedMotion: "reduce" });
  const { releaseScripts, failSlowImage } = await stubBrokenImages(page);
  t.after(async () => { releaseScripts(); failSlowImage(); await page.close(); });
  await page.goto(origin + "/zh/items/failed-body-images", { waitUntil: "commit" });
  await expect.poll(() => page.getByAltText("正文坏图").evaluate((img: HTMLImageElement) => img.complete && !img.naturalWidth)).toBe(true);
  releaseScripts();
  await expect(page.locator("#failed-figure")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /正文第二张/ })).toBeVisible();
  await expect(page.locator("#failed-paragraph")).toBeAttached();
  failSlowImage();
  await expect(page.locator("#failed-paragraph")).toHaveCount(0);
  await expect(page.getByAltText(/坏图/)).toHaveCount(0);
  for (const text of ["保留正文和同段图片。", "保留图注", "保留表格", "print(42)"]) {
    await expect(page.getByText(text, { exact: true })).toBeVisible();
  }
  await page.getByRole("button", { name: /正文第二张/ }).click();
  await expect(page.getByRole("dialog", { name: "图片 2 / 2" }).getByRole("img", { name: "正文第二张" })).toBeVisible();
  await page.keyboard.press("ArrowLeft");
  await expect(page.getByRole("dialog", { name: "图片 1 / 2" }).getByRole("img", { name: "正文第一张" })).toBeVisible();
});

test("failed trending and report covers retire their wrappers after hydration", async (t) => {
  for (const [path, name] of [["/zh/hot", "近 24 小时热度"], ["/zh/daily", "Fixture report"]] as const) {
    const page = await chrome.newPage({ reducedMotion: "reduce" });
    const { releaseScripts, failSlowImage } = await stubBrokenImages(page);
    t.after(async () => { releaseScripts(); failSlowImage(); await page.close(); });
    await page.goto(origin + path, { waitUntil: "commit" });
    const cover = page.locator('img[src="/media-fixture/missing.svg"]');
    await expect.poll(() => cover.evaluate((img: HTMLImageElement) => img.complete && !img.naturalWidth), { message: path }).toBe(true);
    const frame = await cover.evaluateHandle((img) => img.parentElement);
    releaseScripts();
    await expect.poll(() => frame.evaluate((el) => el?.isConnected)).toBe(false);
    await expect(page.getByText(name, { exact: true }).first()).toBeVisible();
    if (path === "/zh/hot") {
      await expect(page.getByRole("img", { name: /近 24 小时热度走势，最新 105，峰值 105/ })).toBeVisible();
    }
    await expect(page.getByText("封面图注", { exact: false })).toHaveCount(0);
  }
});

test("the story page keeps the leaderboard heat when the latest hourly sample has a different value", async (t) => {
  const page = await chrome.newPage({ reducedMotion: "reduce" });
  t.after(() => page.close());
  await visit(page, origin + "/zh/hot");
  const card = page.getByRole("article").filter({ has: page.getByRole("link", { name: runner.story.title }) });
  await expect(card.getByText("110", { exact: true })).toBeVisible();
  await card.getByRole("link", { name: runner.story.title }).click();
  const heat = page.locator("section").filter({ has: page.getByRole("heading", { name: "本事件热度走势" }) }).last();
  const current = heat.locator("dl > div").filter({ hasText: "榜单热度" });
  await expect(current.getByText("110", { exact: true })).toBeVisible();
  await expect(heat.getByRole("img", { name: /最近一次 113/ })).toBeVisible();
  await heat.getByRole("tab", { name: "24 小时" }).click();
  await expect(current.getByText("110", { exact: true })).toBeVisible();
});

test("phone suggestions match exact history aliases in both languages", async () => {
  for (const prefix of ENGLISH ? ["", "/zh"] : [""]) {
    const page = await safari.newPage({ viewport: { width: 390, height: 844 } });
    try {
      await visit(page, origin + prefix + "/all");
      await page.getByRole("button", { name: prefix ? "搜索" : "Search", exact: true }).click();
      const dialog = page.getByRole("dialog");
      const field = dialog.getByRole("searchbox");
      const link = dialog.getByRole("link", { name: /^(查看主题|Explore topic)/ });
      await field.fill("Ｇｒｏｋ－Ｂｕｉｌｄ");
      await expect(link).toHaveAttribute("href", prefix + "/topics/cursor");
      await field.fill("openai foundation");
      await expect(link).toHaveAttribute("href", prefix + "/topics/openai");
      await field.fill("foundation");
      await expect(link).toHaveCount(0);
    } finally {
      await page.close();
    }
  }
});

for (const phone of [false, true]) {
  test(`All news on ${phone ? "phone" : "desktop"}: filter, search, clear and reuse a view`, {
    skip: !ITEM_COPY.showScore || POOL_FIELDS.length < 2,
  }, async () => {
    const page = await (phone ? safari : chrome).newPage({ viewport: { width: phone ? 390 : 820, height: 844 } });
    page.setDefaultTimeout(5_000);
    const button = (name: string | RegExp) => page.getByRole("button", { name, exact: true });
    const edit = async () => {
      await button(/^筛选/).click();
      if (phone) await button(/^技术方向与评分/).click();
    };
    const [a, b] = POOL_FIELDS;
    const fields = a.slug + "." + b.slug;
    const view = "time." + fields + ".55";
    try {
      await visit(page, origin + "/zh/all?page=2");
      await edit();
      await button(b.name).click();
      await button(a.name).click();
      await button("55+").click();
      await button("查看动态").click();
      await expect(page).toHaveURL(origin + "/zh/all?tab=" + view);
      await edit();
      await button("重置").click();
      await page.getByRole("dialog", { name: /筛选动态|技术方向与评分/ }).getByRole("button", { name: "取消" }).click();
      await expect(page.getByRole("link", { name: /^取消最低评分/ })).toBeVisible();
      await expect(page.getByText("全部第 1 页")).toBeVisible();
      if (phone) await button("搜索").click();
      const query = page.getByRole(phone ? "searchbox" : "textbox", { name: "搜索标题和摘要" });
      await query.fill("OpenAI");
      await query.press("Enter");
      await page.getByRole("link", { name: /^按相关度/ }).click();
      await expect(page).toHaveURL(origin + "/zh/all?q=OpenAI&tab=relevance." + fields + ".55");
      await page.getByRole("link", { name: "清空技术方向与评分" }).click();
      await expect(page).toHaveURL(origin + "/zh/all?q=OpenAI&tab=relevance");
      await visit(page, origin + "/zh/all");
      await edit();
      await button(/^沿用上次/).click();
      await expect(page).toHaveURL(origin + "/zh/all?tab=" + view);
      await page.getByRole("link", { name: /^取消最低评分/ }).click();
      await expect(page).toHaveURL(origin + "/zh/all?tab=time." + fields);
    } finally {
      await page.close();
    }
  });
}

test("Safari 13 can follow system colours and open and close mobile search", { timeout: 30_000 }, async () => {
  const context = await safari.newContext({ viewport: { width: 390, height: 844 }, colorScheme: "light" });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => {
    if (message.type() === "error" && /TypeError|ReferenceError/.test(message.text())) errors.push(message.text());
  });
  try {
    // Safari before 14 exposes only addListener/removeListener on its media queries.
    await page.addInitScript(() => {
      const matchMedia = window.matchMedia.bind(window);
      window.matchMedia = media => {
        const query = matchMedia(media);
        Object.defineProperties(query, {
          addEventListener: { value: undefined },
          removeEventListener: { value: undefined },
        });
        return query;
      };
    });
    await visit(page, origin + "/zh");
    await expect(page.getByRole("link", { name: item.title, exact: true })).toBeVisible();
    await page.emulateMedia({ colorScheme: "dark" });
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await page.emulateMedia({ colorScheme: "light" });
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");

    await page.getByRole("button", { name: "搜索", exact: true }).click();
    const dialog = page.locator('[role="dialog"][aria-label="搜索"]');
    await expect(dialog.getByRole("searchbox")).toBeFocused();
    await page.setViewportSize({ width: 900, height: 844 });
    await expect(dialog).toHaveAttribute("inert", "");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: "搜索", exact: true }).click();
    await expect(dialog.getByRole("searchbox")).toBeFocused();
    await dialog.getByRole("button", { name: "取消", exact: true }).click();
    await expect(dialog).toHaveAttribute("inert", "");
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});
test('reader enhancements wait for visible code and update only the picture that loaded',async()=>{
  const context=await safari.newContext({viewport:{width:390,height:844}});
  const page=await context.newPage();
  const scripts:string[]=[];page.on('request',r=>{if(r.url().includes('/assets/')&&r.url().includes('highlight-'))scripts.push(r.url());});
  await page.route('**/reader-image/*.svg',route=>route.fulfill({contentType:'image/svg+xml',body:`<svg xmlns="http://www.w3.org/2000/svg" width="${route.request().url().endsWith('/tiny.svg')?16:640}" height="360"><rect width="640" height="360" fill="red"/></svg>`}));
  try{
    await visit(page,origin+'/zh/items/reader-fixture');
    await expect(page.getByRole('heading',{name:'阅读增强检查',exact:true})).toBeVisible();
    await expect(page.locator('.code-block-copy')).toHaveCount(2);
    assert.deepEqual(scripts,[],'reading the introduction must not download the offscreen highlighter');
    const source=page.locator('.prose pre code').first();
    assert.equal(await source.textContent(),codeSource);
    await source.scrollIntoViewIfNeeded();
    await expect.poll(() => source.evaluate(code => {
      const plain = getComputedStyle(code).color;
      return [...code.querySelectorAll("*")].some(token =>
        token.textContent?.trim() && getComputedStyle(token).color !== plain);
    }), { message: "visible code should show syntax in a different colour" }).toBe(true);
    assert.equal(await source.textContent(),codeSource,'colouring preserves the copyable text');
    assert.equal(scripts.length,1);
    await page.locator('.code-block-copy').first().click();
    await expect(page.locator('.code-block-copy').first()).toHaveText('已复制');
    assert.equal(await page.locator('.prose pre code').nth(1).textContent(),'x = 1');
    for(let i=0;i<12;i++){
      const picture=page.locator(`.prose img[alt="正文配图 ${i}"]`);
      await picture.scrollIntoViewIfNeeded();
      await expect(picture).toHaveAttribute('role','button');
    }
    const tiny=page.locator('.prose img[alt="小图标"]');await tiny.scrollIntoViewIfNeeded();
    await expect(tiny).not.toHaveAttribute('role','button');
    await expect(page.locator('.prose a img')).not.toHaveAttribute('role','button');
    await page.getByRole('navigation',{name:'正文语言'}).getByRole('link',{name:'中文',exact:true}).click();
    await expect(page.getByText('已保存的中文译文',{exact:true})).toBeVisible();
    assert.equal(await page.locator('.code-block-copy').count(),0);
  }finally{await context.close();}
});

test('a cold player keeps its preview when the original is too large and can be played again', async () => {
  const context = await chrome.newContext();
  const page = await context.newPage();
  let attempts = 0;
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"></svg>';
  await page.route('**/reader-image/cold.mp4', route => route.fulfill({ status: 202, body: '' }));
  await page.route('**/reader-image/poster.svg?**', route => {
    if (new URL(route.request().url()).searchParams.get('mode') === 'full' && ++attempts === 1) {
      return route.fulfill({ status: 502, body: '' });
    }
    return route.fulfill({ contentType: 'image/svg+xml', body: svg });
  });
  try {
    await visit(page, origin + '/zh/items/reader-fixture');
    const player = page.locator('video[aria-label="示范动图"]');
    await expect(page.locator('.code-block-copy')).toHaveCount(2);
    await player.evaluate(video => (video as HTMLVideoElement).play().catch(() => {}));
    await expect.poll(() => attempts).toBe(1);
    await expect.poll(() => player.evaluate(video => (video as HTMLVideoElement).error)).toBeNull();
    await player.evaluate(video => (video as HTMLVideoElement).play().catch(() => {}));
    await expect(page.locator('img[alt="示范动图"]')).toBeVisible();
    assert.equal(attempts, 2);
  } finally {
    await context.close();
  }
});

test('deep reading returns to its anchor, including folded dates',async()=>{
  const context=await safari.newContext({viewport:{width:390,height:844}});
  const page=await context.newPage();
  try{
    await visit(page,origin+"/zh"+'?tag=long-reading');
    await expect(page.locator('[data-card-key]')).toHaveCount(180);
    // A day of another year carries its year (monthDay), so from 2027 on this fixture's day reads 2026年10月4日.
    await page.getByRole('button',{name:/^收起(?:2026年)?10月4日$/}).click();
    await expect(page.locator('[data-card-key]')).toHaveCount(120);
    await page.getByRole('link',{name:'长列表文章 160',exact:true}).scrollIntoViewIfNeeded();
    const readingCard = () => page.evaluate(() => {
      const card = document.elementFromPoint(innerWidth / 2, innerHeight / 2)?.closest<HTMLElement>('[data-card-key]');
      return card?.dataset.cardKey;
    });
    const before = await readingCard();
    assert.ok(before, 'a card is visible at the reading position before opening the article');
    await page.getByRole('link',{name:'长列表文章 160',exact:true}).click();
    await expect(page.getByText('固定正文',{exact:true})).toBeVisible();
    await page.goBack();
    await expect(page.locator('[data-card-key]')).toHaveCount(120);
    await expect.poll(readingCard).toBe(before);
    await expect(page.getByRole('button',{name:/^展开(?:2026年)?10月4日$/})).toBeVisible();
  }finally{await context.close();}
});


test("desktop switches the home and article in both directions and keeps shared addresses", async () => {
  const context = await chrome.newContext({ viewport: { width: 1200, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  try {
    await visit(page, origin + "/?category=ai-models#picks");
    await expect(page).toHaveURL(origin + "/?category=ai-models#picks");
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    const more = page.getByRole("button", { name: "More", exact: true });
    const english = page.getByRole("navigation", { name: "Language", exact: true });
    const chinese = page.getByRole("navigation", { name: "语言", exact: true });

    await more.click();
    await expect(page.getByRole("dialog", { name: "More" })).toContainText(/Appearance.*Font.*Language/s);
    await expect(english.getByRole("link", { name: "English" })).toHaveAttribute("aria-current", "page");
    await english.getByRole("link", { name: "中文" }).click();
    await expect(page).toHaveURL(origin + "/zh?category=ai-models#picks");
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
    await expect(page.getByRole("region", { name: "中文版" })).toHaveCount(0);
    await page.getByRole("button", { name: "更多", exact: true }).click();
    await chinese.getByRole("link", { name: "English" }).click();
    await expect(page).toHaveURL(origin + "/?category=ai-models#picks");

    const article = "/items/navigation-fixture?from=timeline#details";
    await visit(page, origin + article);
    await expect(page.getByRole("heading", { name: "English fixture headline" })).toBeVisible();
    await more.click();
    await english.getByRole("link", { name: "中文" }).click();
    await expect(page).toHaveURL(origin + "/zh" + article);
    await page.getByRole("button", { name: "更多", exact: true }).click();
    await chinese.getByRole("link", { name: "English" }).click();
    await expect(page).toHaveURL(origin + article);
    await page.reload();
    await expect(page.getByRole("heading", { name: "English fixture headline" })).toBeVisible();
    const shared = await context.newPage();
    await shared.goto(page.url());
    await expect(shared.locator("html")).toHaveAttribute("lang", "en");
    await expect(shared.getByRole("heading", { name: "English fixture section" })).toBeVisible();
  } finally { await context.close(); }
});

test("switching languages follows the section selected in the license contents", async () => {
  const page = await chrome.newPage({ viewport: { width: 1200, height: 900 }, reducedMotion: "reduce" });
  try {
    await visit(page, origin + "/licenses");
    const fonts = page.getByRole("navigation", { name: "Contents" }).getByRole("link", { name: /Fonts/ });
    const anchor = await fonts.getAttribute("href");
    await fonts.click();
    await expect(page.getByRole("heading", { name: /Fonts/ })).toBeInViewport();
    await page.getByRole("button", { name: "More", exact: true }).click();
    await page.getByRole("navigation", { name: "Language" }).getByRole("link", { name: "中文" }).click();
    await expect(page).toHaveURL(origin + "/zh/licenses" + anchor);
    await expect(page.getByRole("heading", { name: /字体/ })).toBeInViewport();
  } finally { await page.close(); }
});

test("the mobile edition switches between canonical settings pages", async () => {
  const context = await safari.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  try {
    await visit(page, origin + "/");
    await expect(page).toHaveURL(origin + "/");
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await page.getByRole("navigation", { name: "Tabs" }).getByRole("link", { name: "More" }).click();
    await expect(page).toHaveURL(origin + "/more");
    await visit(page, origin + "/more?from=menu#settings");
    await expect(page.getByRole("main")).toContainText(/Appearance.*Font.*Language/s);
    await page.getByRole("navigation", { name: "Language", exact: true }).getByRole("link", { name: "中文" }).click();
    await expect(page).toHaveURL(origin + "/zh/more");
    await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
    await page.getByRole("navigation", { name: "底部导航" }).getByRole("link", { name: "精选" }).click();
    await expect(page).toHaveURL(origin + "/zh");
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
    await page.getByRole("navigation", { name: "底部导航" }).getByRole("link", { name: "我的" }).click();
    await page.getByRole("navigation", { name: "语言", exact: true }).getByRole("link", { name: "English" }).click();
    await expect(page).toHaveURL(origin + "/more");
  } finally { await context.close(); }
});


test("English search, report links and missing content stay in English", async () => {
  const context = await chrome.newContext({ viewport: { width: 1200, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  try {
    await visit(page, origin + "/");
    for (const [id, summary] of [[item.id, "English fixture summary"], ["x-avatar", "X fixture summary"]]) {
      const card = page.locator(`[data-item-id="${id}"]`);
      await expect(card).toContainText(summary!);
      await expect.poll(() => card.locator("header img").evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);
    }
    const search = page.getByLabel("Search titles and summaries", { exact: true }).filter({ visible: true });
    await search.fill("fixture");
    await search.press("Enter");
    await expect(page).toHaveURL(origin + "/all?q=fixture");
    await expect(page.getByRole("heading", { name: "Search: “fixture”" })).toBeVisible();
    await expect(page.getByRole("link", { name: "English fixture headline" })).toHaveAttribute("href", /\/items\/navigation-fixture/);
    await search.fill("absent");
    await search.press("Enter");
    await expect(page.getByText("Nothing found", { exact: true })).toBeVisible();

    await visit(page, origin + "/daily");
    for (const kind of ["daily", "weekly", "monthly"]) {
      await expect(page.locator("main")).toContainText(`Fixture ${kind}`);
      await expect(page.locator("main")).not.toContainText(/[㐀-䶿一-鿿]/);
      const next = kind === "daily" ? "Weekly" : kind === "weekly" ? "Monthly" : null;
      if (next) {
        const link = page.getByRole("link", { name: next, exact: true }).filter({ visible: true }).first();
        await expect(link).toHaveAttribute("href", `/${next.toLowerCase()}`);
        await link.click();
      }
    }
    await page.goto(origin + "/items/pending-summary");
    await expect(page.getByRole("heading", { name: "Original-only headline" })).toBeVisible();
    await page.goto(origin + "/items/unavailable");
    await expect(page.getByRole("heading", { name: "Article not found" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Home", exact: true })).toHaveAttribute("href", "/");
  } finally { await context.close(); }
});
