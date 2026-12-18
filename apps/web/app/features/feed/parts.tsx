// Small building blocks shared by feed items, detail pages and lists.
import { useState } from "react";
import type { FeedItemSummary, MediaView } from "@aihot/contracts/site";
import { IconBookmark, IconPlay } from "../../components/icons";
import { SourceAvatar } from "../../components/ui/SourceAvatar";
import { Lightbox } from "../../components/ui/Lightbox";
import { Picture } from "../../components/ui/Picture";
import { useMediaPreviews } from "../../components/ui/media-previews";
import { toggleStar, useIsStarred } from "../../lib/local-state";
import { useT } from "../../lib/i18n";

/** The text colour of a report: grey once this browser has opened it, so the unread ones stand out. */
export const readTone = (read: boolean, unread: string) => (read ? "text-ink-4" : unread);

/** A publisher's icon or the post author's avatar, even on a summary-only card. */
export function SourceLine({ item, className = "" }: { item: Pick<FeedItemSummary, "source" | "x" | "channel" | "xSource">; className?: string }) {
  if (item.channel === "x" && item.x) {
    return (
      <span className={`flex min-w-0 items-center gap-1.5 ${className}`}>
        <SourceAvatar name={item.x.authorName} avatarUrl={item.x.avatarUrl} avatarSrcSet={item.x.avatarSrcSet} size={16} />
        <span className="truncate text-ink-3">{item.x.authorName}</span>
        <span className="hidden shrink-0 text-ink-4 min-[400px]:inline">@{item.x.handle}</span>
      </span>
    );
  }
  const name = item.xSource ? `@${item.xSource.handle} · X` : item.source.name;
  const avatar = item.xSource?.avatarUrl;
  const icon = item.xSource ? null : item.source.iconUrl;
  return (
    <span className={`flex min-w-0 items-center gap-1.5 ${className}`}>
      {(avatar || icon) && <SourceAvatar id={item.source.id} name={name} avatarUrl={avatar} avatarSrcSet={item.xSource?.avatarSrcSet} iconUrl={icon} iconSrcSet={item.source.iconSrcSet} size={16} />}
      <span className="truncate">{name}</span>
    </span>
  );
}

/** Up to four media thumbnails, kept small in lists (the detail page shows them larger). Videos are stills. */
export function MediaThumbs({ media, className = "" }: { media: MediaView[]; className?: string }) {
  const t = useT();
  const { shown, open, preview, lightbox } = useMediaPreviews(media, 4);
  if (shown.length === 0) return null;
  // Old articles can have a preview URL without its dimensions. Keep those images fetchable
  // near the card for lazy loading, without reserving a blank thumbnail while they load.
  const thumbnails = shown.map((entry) => ({
    ...entry,
    pending: entry.status !== "loaded" && !(entry.item.width && entry.item.height),
  }));
  const visible = thumbnails.filter(({ pending }) => !pending).length;
  const single = (visible || shown.length) === 1;
  return (
    <>
    <div className={`gap-1.5 ${className} ${visible ? "relative flex overflow-hidden" : "absolute noscript:relative noscript:flex noscript:overflow-hidden"}`}>
      {thumbnails.map(({ item: m, key, status, pending }) => {
        const Wrapper = m.kind === "image" ? "button" : "span";
        const layout = pending ? "invisible pointer-events-none absolute w-[112px] noscript:visible noscript:relative"
          : single ? "relative max-w-[240px]" : "relative w-[112px] min-w-0";
        return (
        <Wrapper key={key} {...(m.kind === "image" ? { type: "button" as const, disabled: status !== "loaded", "aria-label": t(`查看图片${m.alt ? `：${m.alt}` : ""}`, `View image${m.alt ? `: ${m.alt}` : ""}`), onClick: (e: React.MouseEvent) => { e.preventDefault(); e.stopPropagation(); open(key); } } : {})} className={`${layout} ${m.kind === "image" ? "z-10 cursor-zoom-in" : ""} overflow-hidden rounded-control border border-line-soft bg-bg-sunk`}>
          <Picture {...preview(key)} src={m.poster ?? m.url} srcSet={m.srcSet} sizes={single ? `${m.width && m.height ? Math.min(240, Math.ceil(112 * m.width / m.height)) : 240}px` : "112px"} width={m.width ?? undefined} height={m.height ?? undefined} alt={m.alt ?? ""} loading="lazy" decoding="async" className={`h-[112px] object-cover ${single && !pending ? "w-auto max-w-[240px]" : "w-full"}`} />
          {m.kind === "video" && (
            <span className="absolute inset-0 grid place-items-center" aria-hidden="true">
              <span className="grid size-8 place-items-center rounded-full bg-black/55 text-white">
                <IconPlay size={12} className="ml-px" />
              </span>
            </span>
          )}
        </Wrapper>
      ); })}
    </div>
    <Lightbox {...lightbox} />
    </>
  );
}

type Starrable = Pick<FeedItemSummary, "id" | "title" | "summary" | "source" | "publishedAt" | "score" | "selected">;

/** Whether an item is in this browser's 收藏, a toggle, and a counter that bumps when it is added. */
export function useStar(item: Starrable) {
  const on = useIsStarred(item.id);
  const [pulse, setPulse] = useState(0);
  const toggle = () => {
    const added = toggleStar({
      id: item.id, title: item.title, summary: item.summary, sourceName: item.source.name,
      publishedAt: item.publishedAt, score: item.score, aiSelected: item.selected,
    });
    if (added) setPulse((p) => p + 1);
  };
  return { on, toggle, pulse };
}

/** Bookmark toggle kept in this browser (收藏): 26px, or sized by `className`. */
export function StarButton({ item, className = "size-[26px]" }: { item: Starrable; className?: string }) {
  const { on, toggle, pulse } = useStar(item);
  const t = useT();
  const label = on ? t("取消收藏", "Remove from Saved") : t("收藏", "Save");
  return (
    <button
      type="button"
      aria-pressed={on}
      aria-label={label}
      title={label}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        toggle();
      }}
      className={`relative z-10 inline-flex shrink-0 items-center justify-center rounded-control press ${on ? "text-accent" : "text-ink-4 hover:bg-bg-sunk hover:text-ink-2"} ${className}`}
    >
      <span key={pulse} className={`flex ${pulse ? "anim-bump" : ""}`}>
        <IconBookmark size={16} filled={on} />
      </span>
    </button>
  );
}
