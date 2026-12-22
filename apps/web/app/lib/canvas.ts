// Shared canvas plumbing for interactive drawings (About page river): theme-aware RGB palette
// resolved from CSS tokens, easing helpers and pointer tracking.

export type RGB = [number, number, number];
export const rgba = (c: RGB, a: number) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;
export const smooth = (u: number) => (u <= 0 ? 0 : u >= 1 ? 1 : u * u * (3 - 2 * u));
export const easeOut = (u: number) => 1 - (1 - Math.min(1, Math.max(0, u))) ** 3;
export const easeInOut = (u: number) => (1 - Math.cos(Math.PI * Math.min(1, Math.max(0, u)))) / 2;

export interface Palette {
  ink: RGB;
  accent: RGB;
  /** --line-strong laid on the card. */
  line: RGB;
  surface: RGB;
  /** The card under the accent wash (a release's header). */
  wash: RGB;
  /** Page body background colour. */
  bg: RGB;
  dark: boolean;
  font: string;
}

/** Resolves the theme tokens (some translucent) to solid colours through a 1×1 canvas. */
export function readPalette(): Palette {
  const probe = document.createElement("canvas");
  probe.width = probe.height = 1;
  const ctx = probe.getContext("2d", { willReadFrequently: true })!;
  const root = getComputedStyle(document.documentElement);
  const body = getComputedStyle(document.body);
  const token = (name: string) => root.getPropertyValue(name).trim();
  const paint = (...layers: string[]): RGB => {
    ctx.clearRect(0, 0, 1, 1);
    for (const css of layers) {
      if (!css) continue;
      ctx.fillStyle = css;
      ctx.fillRect(0, 0, 1, 1);
    }
    const d = ctx.getImageData(0, 0, 1, 1).data;
    return [d[0]!, d[1]!, d[2]!];
  };
  const bg = paint("#faf9f6", body.backgroundColor);
  return {
    ink: paint("#202a30", token("--ink")),
    accent: paint("#176b75", token("--accent")),
    line: paint("#fff", token("--surface"), token("--line-strong")),
    surface: paint("#fff", token("--surface")),
    wash: paint("#fff", token("--surface"), token("--accent-softer")),
    bg,
    dark: document.documentElement.dataset.theme === "dark" || bg[0] * 0.3 + bg[1] * 0.59 + bg[2] * 0.11 < 110,
    font: body.fontFamily || "system-ui, sans-serif",
  };
}

/** The pointer in the box's coordinates, or null when it leaves. */
export function trackPointer(box: HTMLElement, onChange: (p: { x: number; y: number } | null) => void) {
  const move = (e: PointerEvent) => {
    const r = box.getBoundingClientRect();
    onChange({ x: e.clientX - r.left, y: e.clientY - r.top });
  };
  const leave = () => onChange(null);
  box.addEventListener("pointermove", move);
  box.addEventListener("pointerleave", leave);
  return () => {
    box.removeEventListener("pointermove", move);
    box.removeEventListener("pointerleave", leave);
  };
}
