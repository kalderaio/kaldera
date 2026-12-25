/**
 * A small floating panel anchored to a point or below an element: a non-modal dialog that closes on Escape, on a
 * press outside it, and returns focus to its anchor. Placement keeps it inside its positioned container.
 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import clsx from "clsx";

export function Popover({
  open,
  onClose,
  anchor,
  at,
  label,
  children,
  className,
  placement = "below",
  initialFocus = true,
}: {
  open: boolean;
  onClose: () => void;
  /** The element it opens from: placement is relative to it, and focus returns to it. */
  anchor?: RefObject<HTMLElement | null>;
  /** Or a point in the offset parent's coordinates (e.g. where a chart was clicked). */
  at?: { x: number; y: number };
  label: string;
  children: ReactNode;
  className?: string;
  placement?: "below" | "above";
  initialFocus?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    if (!open) return setPos(null);
    const el = ref.current;
    const parent = el?.offsetParent as HTMLElement | null;
    if (!el || !parent) return;
    const pw = parent.clientWidth;
    const ph = parent.clientHeight;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    let x: number;
    let y: number;
    if (at) {
      x = at.x - w / 2;
      y = at.y + 12 + h > ph ? at.y - 12 - h : at.y + 12;
    } else if (anchor?.current) {
      // Anchored to an element: placed in the window, not its container, which may be a narrow header or status bar.
      const a = anchor.current.getBoundingClientRect();
      const p = parent.getBoundingClientRect();
      const vw = document.documentElement.clientWidth;
      const vh = document.documentElement.clientHeight;
      // Start under the anchor's left edge when there is room, else end at its right edge; never leave the window.
      const vx = a.left + w <= vw - 8 ? a.left : a.right - w;
      const fitsBelow = a.bottom + 6 + h <= vh - 8;
      const fitsAbove = a.top - 6 - h >= 8;
      const above = placement === "above" ? fitsAbove || !fitsBelow : !fitsBelow && fitsAbove;
      x = Math.max(8, Math.min(vx, vw - w - 8)) - p.left;
      y = (above ? a.top - h - 6 : a.bottom + 6) - p.top;
      setPos({ left: x, top: y });
      return;
    } else {
      x = 0;
      y = 0;
    }
    setPos({ left: Math.max(4, Math.min(x, pw - w - 4)), top: Math.max(4, Math.min(y, ph - h - 4)) });
  }, [open, at?.x, at?.y, anchor, placement]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!open) return;
    const back = anchor?.current;
    if (initialFocus) requestAnimationFrame(() => (ref.current?.querySelector<HTMLElement>("[data-autofocus]") ?? ref.current?.querySelector<HTMLElement>("input, button, a[href]"))?.focus());
    const down = (e: PointerEvent) => {
      const t = e.target as Node;
      if (ref.current?.contains(t) || anchor?.current?.contains(t)) return;
      close.current();
    };
    document.addEventListener("pointerdown", down, true);
    return () => {
      document.removeEventListener("pointerdown", down, true);
      if (back && (document.activeElement === document.body || ref.current?.contains(document.activeElement))) back.focus();
    };
  }, [open, anchor, initialFocus]);

  if (!open) return null;
  return (
    <div
      ref={ref}
      role="dialog"
      aria-modal="false"
      aria-label={label}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          close.current();
        }
      }}
      style={pos ?? { left: 0, top: 0, visibility: "hidden" }}
      className={clsx("absolute z-30 rounded-xl border border-line bg-surface shadow-xl", className)}
    >
      {children}
    </div>
  );
}
