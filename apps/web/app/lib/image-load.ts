export function imageLoadFailed(img: HTMLImageElement): boolean {
  return img.complete && img.naturalWidth === 0;
}

export function imageFailureProps(onError: () => void) {
  return {
    ref: (img: HTMLImageElement | null) => { if (img && imageLoadFailed(img)) onError(); },
    onError,
  };
}

function removeImage(root: HTMLElement, img: HTMLImageElement) {
  const content = "img, video, picture, table, pre, blockquote";
  let parent = img.parentElement;
  img.remove();
  while (parent && parent !== root) {
    const next = parent.parentElement;
    if (parent.matches("picture") && !parent.querySelector("img, video")) parent.remove();
    if (parent.matches("a, p") && !parent.textContent?.trim() && !parent.querySelector(content)) parent.remove();
    if (parent.matches("figure") && !parent.querySelector(content)) {
      const body = parent.cloneNode(true) as HTMLElement;
      body.querySelectorAll("figcaption").forEach((caption) => caption.remove());
      if (!body.textContent?.trim()) parent.remove();
    }
    parent = next;
  }
}

/** Enhance server-rendered HTML, including failures that fired before the effect could listen. */
export function observeBodyImages(root: HTMLElement, onLoad?: (img: HTMLImageElement) => void, onRemove?: (img: HTMLImageElement) => void) {
  const remove = (img: HTMLImageElement) => {
    removeImage(root, img);
    onRemove?.(img);
  };
  const error = (event: Event) => {
    if (event.target instanceof HTMLImageElement) remove(event.target);
  };
  const load = (event: Event) => {
    if (event.target instanceof HTMLImageElement) onLoad?.(event.target);
  };
  root.addEventListener("error", error, true);
  if (onLoad) root.addEventListener("load", load, true);
  for (const img of root.querySelectorAll("img")) {
    if (imageLoadFailed(img)) remove(img);
    else onLoad?.(img);
  }
  return () => {
    root.removeEventListener("error", error, true);
    root.removeEventListener("load", load, true);
  };
}
