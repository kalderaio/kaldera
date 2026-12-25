import { useEffect, useRef, useState } from "react";

/** The element's width in CSS pixels, kept current; fallback where layout reports none (tests). */
export function useWidth<T extends HTMLElement>(fallback = 640) {
  const ref = useRef<T>(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    setW(Math.floor(el.clientWidth) || fallback);
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver((e) => {
      const cw = Math.floor(e[0]?.contentRect.width ?? 0);
      if (cw > 0) setW(cw);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [fallback]);
  return [ref, w] as const;
}
