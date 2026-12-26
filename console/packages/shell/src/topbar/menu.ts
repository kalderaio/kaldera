import { useCallback, useEffect, useRef, type KeyboardEvent as ReactKeyboardEvent } from "react";

/**
 * Click-outside and Escape to close, for every top-bar menu. Escape returns focus to the button that opened the
 * menu (WAI-ARIA menu button pattern).
 */
export function useDismiss(open: boolean, close: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        close();
        ref.current?.querySelector<HTMLElement>("button[aria-haspopup]")?.focus();
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, close]);
  return ref;
}

/**
 * Keyboard navigation inside an open menu: arrow keys, Home and End move between items (roving focus), and the
 * first item takes focus when the menu opens.
 */
export function useMenuKeys(open: boolean) {
  const menu = useRef<HTMLDivElement>(null);
  const items = () => [...(menu.current?.querySelectorAll<HTMLElement>("[role^='menuitem']") ?? [])];
  useEffect(() => {
    if (open) requestAnimationFrame(() => (items().find((i) => i.getAttribute("aria-checked") === "true") ?? items()[0])?.focus());
  }, [open]);
  const onKeyDown = useCallback((e: ReactKeyboardEvent) => {
    const list = items();
    const i = list.indexOf(document.activeElement as HTMLElement);
    const go = (n: number) => {
      e.preventDefault();
      list[(n + list.length) % list.length]?.focus();
    };
    if (e.key === "ArrowDown") go(i + 1);
    else if (e.key === "ArrowUp") go(i - 1);
    else if (e.key === "Home") go(0);
    else if (e.key === "End") go(list.length - 1);
    else if (e.key === "Tab") {
      // Tab leaves the menu; it closes through click-outside handling on the next interaction.
    }
  }, []);
  return { menu, onKeyDown };
}

// On small screens every control in the bar is a 44 × 44 touch target (WCAG 2.5.8 asks for 24; we aim for 44).
export const chromeButton =
  "flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-sm text-chrome-fg hover:bg-chrome-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-chrome-focus max-sm:h-11 max-sm:min-w-11 max-sm:justify-center max-sm:px-2";
export const chromeIcon =
  "relative flex size-8 shrink-0 items-center justify-center rounded-lg text-chrome-muted hover:bg-chrome-hover hover:text-chrome-fg focus-visible:outline-2 focus-visible:outline-chrome-focus max-sm:size-11";
export const menuPanel = "absolute end-0 top-10 z-40 rounded-xl border border-line bg-surface p-1.5 text-fg shadow-xl";
export const menuItem = "flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-start text-sm hover:bg-surface-2 focus-visible:bg-surface-2 focus-visible:outline-2 focus-visible:outline-accent";
