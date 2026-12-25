import { useEffect, useRef, useState, type CSSProperties } from "react";

/**
 * Keeps an SVG's labels at 12 px on screen however far the drawing is scaled: returns a ref for the svg and a style
 * whose --vt-fs is 12 px in viewBox units, and that scale.
 */
export function useTextScale(viewBoxWidth: number) {
  const ref = useRef<SVGSVGElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(([e]) => setWidth(e!.contentRect.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const k = width > 0 ? Math.max(1, viewBoxWidth / width) : 1;
  return [ref, { "--vt-fs": `${(12 * k).toFixed(1)}px` } as CSSProperties, k] as const;
}
