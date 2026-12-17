// Shared admin vocabulary keyed by the API's stable values.
import { SELECTION } from "@aihot/industry/selection";
import { L, type Text } from "../../lib/i18n";

export const KIND_LABEL: Record<string, Text> = { rss: "RSS", web_list: L("网页列表", "Web list"), json_list: "JSON", x_search: "X", mp_account: L("公众号", "WeChat account"), external: L("外部上报", "External submission") };
export const MODE_LABEL: Record<string, Text> = { editorial: L("精选", "Editorial"), hot_signal: L("氛围", "Trending signal"), isolated: L("不进新闻", "Isolated") };
export const HEALTH_LABEL: Record<string, Text> = { ok: L("正常", "Healthy"), degraded: L("不稳定", "Unstable"), failing: L("失败", "Failing"), paused: L("已暂停", "Paused"), unknown: L("未检查", "Unchecked") };
export const VISIBILITY_LABEL: Record<string, Text> = { public: L("公开", "Public"), "summary-only": L("仅摘要", "Summary only"), withdrawn: L("已下架", "Withdrawn") };
export const FEEDBACK_STATUS: Record<string, Text> = { new: L("新反馈", "New"), triaged: L("处理中", "In review"), replied: L("已回复", "Replied"), resolved: L("已解决", "Resolved"), spam: L("垃圾信息", "Spam") };
export const FEEDBACK_KIND: Record<string, Text> = { bug: L("漏洞", "Bug"), suggestion: L("建议", "Suggestion"), question: L("提问", "Question"), other: L("其他", "Other") };
export const TIER_LABEL: Record<string, Text> = {
  T1: L("T1 · 官方一手", "T1 · Official first-party"),
  T1_5: L("T1.5 · 官方账号与准官方", "T1.5 · Official or affiliated accounts"),
  T2: L("T2 · 媒体与个人", "T2 · Media and individuals"),
  EXCLUDE_MP: L("排除公众号", "Exclude WeChat accounts"),
};

const CLASS_EN: Record<string, string> = { ecosystem: "Ecosystem and infrastructure", leaderboard: "Benchmark leaderboard" };
export const SELECTION_CLASS_LABEL: Record<string, Text> = Object.fromEntries(
  Object.entries(SELECTION.classes).map(([k, c]) => [k, L(`${c.label}（门槛不低于 ${c.threshold}）`, `${CLASS_EN[k] ?? k.replaceAll("_", " ")} (threshold ${c.threshold}+)`)]),
);

/** English labels for the engine's model capabilities, keyed by their stable API identifiers. */
export const CAPABILITY_EN: Record<string, string> = {
  prefilter: "Editorial screening",
  score: "Selection scoring",
  understand: "Editorial title, summary and rationale",
  summarize: "Title and summary",
  wording: "Editorial wording review",
  structure: "Categories, tags and event facts",
  group: "Story grouping and selection review",
  digest: "Story digest",
  embedding: "Embeddings for grouping and relevance",
  report: "Weekly and monthly briefings",
  translate: "Full-text and quoted-post translation",
  translateCopy: "Bilingual editorial copy",
  feedback: "Feedback screening",
};
