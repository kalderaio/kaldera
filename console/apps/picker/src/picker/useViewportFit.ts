import { useEffect, useState } from "react";

const LG = 1024;

/**
 * The height that fills the viewport from the element's top on large screens (the charts then never scroll the page);
 * null below the large breakpoint, where the page flows. Follows window resizes and layout above it.
 */
export function useViewportFit(el: HTMLElement | null): number | null {
  const [h, setH] = useState<number | null>(null);
  useEffect(() => {
    if (!el) return;
    let frame = 0;
    const measure = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (window.innerWidth < LG) return setH(null);
        const top = el.getBoundingClientRect().top + (el.closest("main")?.scrollTop ?? 0);
        setH(Math.max(520, Math.floor(window.innerHeight - top)));
      });
    };
    measure();
    window.addEventListener("resize", measure);
    const ro = typeof ResizeObserver !== "undefined" && el.parentElement ? new ResizeObserver(measure) : null;
    if (ro && el.parentElement) ro.observe(el.parentElement);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", measure);
      ro?.disconnect();
    };
  }, [el]);
  return h;
}
