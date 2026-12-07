import type { CheerioAPI } from "cheerio";
import { isNonArticleImage } from "../lib/image-url.ts";
import { escapeXml } from "../lib/text.ts";
import { isXVideoUrl } from "../lib/video-url.ts";
import type { MediaItem } from "./materials.ts";

/** Render an authorized X attachment through the shared article player. */
export function xVideoFigure(media: MediaItem): string {
  if (media.kind !== "video" || !isXVideoUrl(media.url)) return "";
  const poster = media.poster ? ` poster="${escapeXml(media.poster)}"` : "";
  return `<figure><video src="${escapeXml(media.url)}"${poster} controls playsinline preload="none"></video></figure>`;
}

/** Only video sources survive; a rejected poster must not leave a player with nothing to show. */
export function normalizeVideos($: CheerioAPI): void {
  $("source").each((_, el) => {
    const source = $(el);
    if (!source.parent().is("video") || !source.attr("src")?.trim()) source.remove();
  });
  $("video").each((_, el) => {
    const video = $(el);
    const poster = video.attr("poster");
    if (poster && isNonArticleImage(poster)) video.removeAttr("poster");
    if (video.attr("src")?.trim() || video.children("source[src]").length) {
      video.attr({ controls: "", playsinline: "", preload: "none" });
    } else {
      video.removeAttr("controls playsinline preload");
      if (!video.attr("poster")) {
        // Unwrap safe fallback content without joining the surrounding words.
        if (el.prev) video.before(" ");
        if (el.next) video.after(" ");
        video.replaceWith(video.contents());
      }
    }
  });
}
