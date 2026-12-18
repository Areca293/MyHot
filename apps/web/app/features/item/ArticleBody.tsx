// An article body as the server sent it (sanitised HTML, in the first HTML response), enhanced after
// hydration: code blocks get a head with the language and a copy button and are coloured on demand,
// and pictures that are not links open in the viewer, stepping through the body's pictures.
import { useEffect, useRef, useState } from "react";
import { Lightbox } from "../../components/ui/Lightbox";
import { copyText } from "../../lib/clipboard";
import { observeBodyImages } from "../../lib/image-load";
import { translator, useLocale, type Locale } from "../../lib/i18n";

function fullImageUrl(preview: string, signature?: string): string {
  if (!signature) return preview;
  const url = new URL(preview);
  url.searchParams.set("mode", "full");
  url.searchParams.set("sig", signature);
  return url.href;
}

/** Pictures worth enlarging: not inside a link, not tiny icons. */
function canZoom(img: HTMLImageElement): boolean {
  return !img.closest("a") && img.naturalWidth >= 120;
}

function zoomable(root: HTMLElement): HTMLImageElement[] {
  return [...root.querySelectorAll("img")].filter((img) =>
    canZoom(img) && img.getClientRects().length > 0 && getComputedStyle(img).visibility === "visible"
  );
}

function enhanceCode(root: HTMLElement, locale: Locale): () => void {
  const t = translator(locale);
  const blocks = [...root.querySelectorAll<HTMLPreElement>("pre")].filter((pre) => pre.textContent?.trim());
  if (!blocks.length) return () => {};
  let disposed = false;
  const timers = new Set<ReturnType<typeof setTimeout>>();
  let highlighter: Promise<typeof import("./highlight")> | undefined;
  const pending = new Map<Element, { code: HTMLElement; source: string; label: HTMLElement }>();
  // Plain code and copying are available immediately. Colour only code near the reader, and
  // download the language parser only when there is something there to colour.
  const observer = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      const block = pending.get(entry.target);
      if (!block) continue;
      pending.delete(entry.target);
      observer.unobserve(entry.target);
      colour(block.code, block.source, block.label);
    }
  }, { rootMargin: "200px 0px" });
  const observe = (pre: HTMLPreElement, code: HTMLElement, source: string, label: HTMLElement) => {
    pending.set(pre, { code, source, label });
    observer.observe(pre);
  };
  for (const pre of blocks) {
    const code = pre.querySelector("code") ?? pre;
    const source = code.textContent ?? "";
    const wrapped = pre.parentElement?.classList.contains("code-block");
    if (wrapped) {
      // Enhanced by an earlier run of this effect: only the colours may still be missing.
      const label = pre.parentElement!.querySelector<HTMLElement>(".code-block-head span");
      if (!code.classList.contains("hljs") && label) observe(pre, code, source, label);
      continue;
    }
    const shell = document.createElement("div");
    shell.className = "code-block";
    const head = document.createElement("div");
    head.className = "code-block-head";
    const label = document.createElement("span");
    label.textContent = t("代码", "Code");
    const button = document.createElement("button");
    button.type = "button";
    button.className = "code-block-copy";
    button.textContent = t("复制", "Copy");
    button.setAttribute("aria-label", t("复制代码", "Copy code"));
    let reset: ReturnType<typeof setTimeout> | undefined;
    button.addEventListener("click", async () => {
      // A second copy starts its own wait, so the label does not turn back early.
      if (reset !== undefined) {
        clearTimeout(reset);
        timers.delete(reset);
      }
      let ok = true;
      try {
        await copyText(source);
      } catch {
        ok = false;
      }
      button.dataset.status = ok ? "copied" : "error";
      button.textContent = ok ? t("已复制", "Copied") : t("请手动复制", "Copy manually");
      const timer = setTimeout(() => {
        timers.delete(timer);
        reset = undefined;
        button.dataset.status = "";
        button.textContent = t("复制", "Copy");
      }, ok ? 1500 : 2400);
      reset = timer;
      timers.add(timer);
    });
    head.append(label, button);
    pre.parentNode?.insertBefore(shell, pre);
    shell.append(head, pre);
    observe(pre, code, source, label);
  }
  function colour(code: HTMLElement, source: string, label: HTMLElement) {
    void (highlighter ??= import("./highlight"))
      .then(({ highlightCode }) => {
        if (disposed || !code.isConnected || code.classList.contains("hljs")) return;
        const coloured = highlightCode(source, locale);
        if (!coloured) return;
        // highlight.js escapes the text it is given; its output is only that text and its own spans.
        code.innerHTML = coloured.html;
        code.classList.add("hljs");
        label.textContent = coloured.label;
      })
      .catch(() => {});
  }
  return () => {
    disposed = true;
    observer.disconnect();
    pending.clear();
    for (const timer of timers) clearTimeout(timer);
  };
}

export function ArticleBody({ html, bodyKey }: { html: string; bodyKey?: string }) {
  const locale = useLocale();
  const ref = useRef<HTMLDivElement>(null);
  const [viewer, setViewer] = useState<{ html: string; images: HTMLImageElement[]; active: HTMLImageElement | null } | null>(null);
  const images = viewer?.html === html ? viewer.images : [];
  const index = viewer?.active ? images.indexOf(viewer.active) : -1;
  useEffect(() => {
    const root = ref.current;
    if (!root) return;
    const cleanCode = enhanceCode(root, locale);
    const t = translator(locale);
    const mark = (img: HTMLImageElement) => {
      if (canZoom(img)) {
        img.classList.add("zoomable");
        img.tabIndex = 0;
        img.setAttribute("role", "button");
        img.setAttribute("aria-label", img.alt ? t(`查看大图：${img.alt}`, `View full size: ${img.alt}`) : t("查看大图", "View full size"));
      } else if (img.classList.contains("zoomable")) {
        img.classList.remove("zoomable");
        img.removeAttribute("tabindex");
        img.removeAttribute("role");
        img.removeAttribute("aria-label");
      }
    };
    const cleanImages = observeBodyImages(root, mark, (img) => {
      setViewer((prev) => prev?.images.includes(img) ? {
        ...prev,
        images: prev.images.filter((image) => image !== img),
        active: prev.active === img ? null : prev.active,
      } : prev);
    });
    // A first play can arrive before the background encoder has finished.
    const onVideoError = (event: Event) => {
      const video = event.target;
      if (!(video instanceof HTMLVideoElement) || !video.dataset.fullSig) return;
      const image = document.createElement("img");
      image.alt = video.getAttribute("aria-label") ?? "";
      image.onload = () => {
        video.replaceWith(image);
        mark(image);
      };
      // If the original is too large to serve, keep the poster and let the reader try playback again.
      image.onerror = () => video.replaceWith(video.cloneNode(true));
      image.src = fullImageUrl(video.poster, video.dataset.fullSig);
    };
    const showImage = (e: MouseEvent | KeyboardEvent) => {
      const img = e.target instanceof HTMLImageElement ? e.target : null;
      if (!img || !img.classList.contains("zoomable")) return;
      const list = zoomable(root);
      if (!list.includes(img)) return;
      e.preventDefault();
      setViewer({ html, images: list, active: img });
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Enter" || e.key === " ") showImage(e);
    };
    root.addEventListener("error", onVideoError, true);
    root.addEventListener("click", showImage);
    root.addEventListener("keydown", onKeyDown);
    return () => {
      cleanCode();
      cleanImages();
      root.removeEventListener("error", onVideoError, true);
      root.removeEventListener("click", showImage);
      root.removeEventListener("keydown", onKeyDown);
    };
  }, [html, locale]);
  return (
    <>
      <div ref={ref} data-article-body={bodyKey} className="prose" dangerouslySetInnerHTML={{ __html: html }} />
      <Lightbox
        images={images.map((img) => ({ src: fullImageUrl(img.src, img.dataset.fullSig), alt: img.alt }))}
        index={index < 0 ? null : index}
        onIndex={(i) => setViewer((prev) => prev && { ...prev, active: prev.images[i] ?? null })}
        onClose={() => setViewer((prev) => prev && { ...prev, active: null })}
        origin={(i) => images[i]}
      />
    </>
  );
}
