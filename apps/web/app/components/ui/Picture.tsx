import type { ComponentPropsWithRef } from "react";

/**
 * Proxied responsive image. Keeps the Picture component surface for callers while serving WebP/JPEG
 * renditions directly without requesting separate -avif variants.
 */
export function Picture({ srcSet, sizes, ...img }: ComponentPropsWithRef<"img">) {
  return <img srcSet={srcSet} sizes={sizes} {...img} />;
}
