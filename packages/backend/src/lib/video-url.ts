// Only MP4 files from X's video CDN can be signed for inline X playback.
export function isXVideoUrl(input: string): boolean {
  const url = URL.parse(input);
  return url?.origin === "https://video.twimg.com" && !url.username && !url.password && !url.hash
    && /^\/(?:amplify_video|ext_tw_video|tweet_video)\/.+\.mp4$/i.test(url.pathname);
}

/** A publisher's external player becomes a link to the same video on its platform. */
export function embeddedVideoLink(src: string, pageUrl?: string): { url: string; label: string } | null {
  const url = URL.parse(src, pageUrl);
  if (!url || !/^https?:$/.test(url.protocol) || url.username || url.password || url.port) return null;
  if (["www.youtube.com", "youtube.com", "www.youtube-nocookie.com", "youtube-nocookie.com"].includes(url.hostname)) {
    const id = /^\/embed\/([\w-]{11})\/?$/.exec(url.pathname)?.[1];
    return id ? { url: `https://www.youtube.com/watch?v=${id}`, label: "YouTube" } : null;
  }
  if (url.hostname !== "player.vimeo.com") return null;
  const id = /^\/video\/(\d+)\/?$/.exec(url.pathname)?.[1];
  if (!id) return null;
  const share = url.searchParams.get("h");
  return { url: `https://vimeo.com/${id}${share && /^[\da-f]{10}$/i.test(share) ? `/${share}` : ""}`, label: "Vimeo" };
}

// Video watch/share/embed addresses name players, whose controls and recommendations are not articles.
export function isVideoPageUrl(input: string): boolean {
  let url: URL;
  try { url = new URL(input); } catch { return false; }
  if (!/^https?:$/.test(url.protocol)) return false;
  const host = url.hostname.toLowerCase();
  if (/^(?:www\.|m\.)?youtube\.com$/.test(host)) {
    return (/^\/watch\/?$/.test(url.pathname) && !!url.searchParams.get("v")) || /^\/(?:shorts|embed|v)\/[^/]+\/?$/.test(url.pathname);
  }
  if (host === "youtu.be") return /^\/[^/]+\/?$/.test(url.pathname);
  if (host === "vimeo.com" || host === "www.vimeo.com") return /^\/\d+(?:\/[a-zA-Z0-9]+)?\/?$/.test(url.pathname);
  return host === "player.vimeo.com" && /^\/video\/\d+\/?$/.test(url.pathname);
}
