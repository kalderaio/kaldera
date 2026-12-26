/** A button that opens a short menu: arrows move, Escape closes, and the focus goes back to the button. */
import { useId, useLayoutEffect, useRef, useState, useEffect, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { clsx } from "clsx";
import { Check, type LucideIcon } from "lucide-react";

export type MenuItem = { key: string; label: string; icon?: LucideIcon; hint?: string; danger?: boolean; disabled?: boolean; checked?: boolean; /** Checked on its own, not one of several; the menu stays open. */ toggle?: boolean; rule?: boolean; onSelect: () => void };

export function Menu({ label, items, children, className, onOpenChange, buttonProps }: { label: string; items: MenuItem[]; children: ReactNode; className?: string; onOpenChange?: (open: boolean) => void; buttonProps?: React.ButtonHTMLAttributes<HTMLButtonElement> }) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ top: number; left: number } | null>(null);
  const open = !!at;
  const close = (back = true) => {
    setAt(null);
    onOpenChange?.(false);
    if (back) button.current?.focus();
  };
  useLayoutEffect(() => {
    if (!open || !menu.current) return;
    const m = menu.current.getBoundingClientRect();
    const b = button.current!.getBoundingClientRect();
    const top = b.bottom + 4 + m.height > window.innerHeight ? Math.max(8, b.top - 4 - m.height) : b.bottom + 4;
    setAt({ top, left: Math.max(8, Math.min(b.left, window.innerWidth - m.width - 8)) });
    menu.current.querySelector<HTMLElement>("[role^=menuitem]:not(:disabled)")?.focus();
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => {
      if (!menu.current?.contains(e.target as Node) && !button.current?.contains(e.target as Node)) close(false);
    };
    document.addEventListener("mousedown", away);
    window.addEventListener("scroll", away, true);
    return () => {
      document.removeEventListener("mousedown", away);
      window.removeEventListener("scroll", away, true);
    };
  });
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape" || e.key === "Tab") {
      e.preventDefault();
      e.stopPropagation();
      return close();
    }
    const all = [...(menu.current?.querySelectorAll<HTMLElement>("[role^=menuitem]:not(:disabled)") ?? [])];
    const i = all.indexOf(document.activeElement as HTMLElement);
    const to = { ArrowDown: (i + 1) % all.length, ArrowUp: (i - 1 + all.length) % all.length, Home: 0, End: all.length - 1 }[e.key];
    if (to === undefined) return;
    e.preventDefault();
    all[to]?.focus();
  };
  return (
    <>
      <button
        {...buttonProps}
        ref={button}
        type="button"
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        className={className}
        onClick={() => {
          if (open) return close();
          const r = button.current!.getBoundingClientRect();
          setAt({ top: r.bottom + 4, left: r.left });
          onOpenChange?.(true);
        }}
      >
        {children}
      </button>
      {at &&
        createPortal(
          <div ref={menu} id={id} role="menu" aria-label={label} onKeyDown={onKeyDown} style={{ position: "fixed", ...at }} className="z-50 max-h-[min(28rem,80dvh)] w-64 overflow-y-auto rounded-lg border border-line bg-surface p-1 shadow-card">
            {items.map((x) => (
              <button
                key={x.key}
                type="button"
                role={x.checked === undefined ? "menuitem" : x.toggle ? "menuitemcheckbox" : "menuitemradio"}
                aria-checked={x.checked}
                tabIndex={-1}
                disabled={x.disabled}
                onClick={() => {
                  if (!x.toggle) close(false);
                  x.onSelect();
                }}
                className={clsx(
                  "flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-start text-sm hover:bg-surface-2 focus:bg-surface-2 focus:outline-none disabled:opacity-50",
                  x.danger ? "text-bad" : "text-fg",
                  x.checked && "bg-accent-soft",
                  x.rule && "mt-1 border-t border-line",
                )}
              >
                {x.icon && <x.icon aria-hidden className="size-4 shrink-0 text-fg-muted" />}
                <span className="min-w-0 flex-1">{x.label}</span>
                {x.toggle && x.checked && <Check aria-hidden className="size-4 shrink-0 text-accent" />}
                {x.hint && <span aria-hidden className="shrink-0 text-xs text-fg-muted">{x.hint}</span>}
              </button>
            ))}
          </div>,
          document.body,
        )}
    </>
  );
}
