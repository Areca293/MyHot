import { useRef, useState } from "react";
import type { MediaView } from "@aihot/contracts/site";
import { imageLoadFailed } from "../../lib/image-load";

type PreviewStatus = "loaded" | "failed";

/** Render pending previews for SSR and lazy loading, but zoom only images the browser has loaded. */
export function useMediaPreviews(media: MediaView[], limit: number, keepVideos = false) {
  const [statuses, setStatuses] = useState<ReadonlyMap<string, PreviewStatus>>(() => new Map());
  const [selected, setSelected] = useState<string | null>(null);
  const elements = useRef(new Map<string, HTMLImageElement>());
  const update = (key: string, status: PreviewStatus) => {
    setStatuses((prev) => prev.get(key) === status ? prev : new Map(prev).set(key, status));
    if (status === "failed") setSelected((prev) => prev === key ? null : prev);
  };
  const shown = media.slice(0, limit).map((item, i) => {
    const key = JSON.stringify([i, item.kind, item.url, item.poster, item.srcSet]);
    return { item, key, status: statuses.get(key) };
  }).filter(({ item, status }) => status !== "failed" || (keepVideos && item.kind === "video"));
  const zoomable = shown.filter(({ item, status }) => item.kind === "image" && status === "loaded");
  const index = zoomable.findIndex(({ key }) => key === selected);
  return {
    shown,
    open: setSelected,
    preview: (key: string) => ({
      ref: (img: HTMLImageElement | null) => {
        if (img) {
          elements.current.set(key, img);
          if (img.complete) update(key, imageLoadFailed(img) ? "failed" : "loaded");
        } else {
          elements.current.delete(key);
        }
      },
      onLoad: () => update(key, "loaded"),
      onError: () => update(key, "failed"),
    }),
    lightbox: {
      images: zoomable.map(({ item }) => ({ src: item.fullUrl ?? item.url, alt: item.alt })),
      index: index < 0 ? null : index,
      onIndex: (i: number) => setSelected(zoomable[i]?.key ?? null),
      onClose: () => setSelected(null),
      origin: (i: number) => {
        const entry = zoomable[i];
        return entry ? elements.current.get(entry.key)?.closest("button") : null;
      },
    },
  };
}
