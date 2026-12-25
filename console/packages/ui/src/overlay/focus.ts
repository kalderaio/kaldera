const FOCUSABLE = "a[href], button, input, select, textarea, summary, [tabindex]";

/** Keyboard-reachable elements inside `root`, in DOM order. */
export function focusables(root: HTMLElement | null): HTMLElement[] {
  if (!root) return [];
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    (el) => !(el as HTMLButtonElement).disabled && el.tabIndex >= 0 && !el.closest("[hidden], [inert], [aria-hidden='true']") && (el as HTMLInputElement).type !== "hidden",
  );
}

/** Modal overlays open now, innermost last: only the innermost handles Escape and Tab. */
export const modalStack: object[] = [];
