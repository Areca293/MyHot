import { lazy, Suspense, useRef, type ComponentProps } from "react";
export type { LightboxImage } from "./LightboxViewer";

const Viewer = lazy(() => import("./LightboxViewer").then(m => ({ default: m.Lightbox })));

export function Lightbox(props: ComponentProps<typeof Viewer>) {
  // Keep the viewer mounted after its first open so closing animation and focus return can finish.
  const opened = useRef(false);
  if (props.index !== null) opened.current = true;
  return opened.current ? <Suspense fallback={null}><Viewer {...props} /></Suspense> : null;
}
