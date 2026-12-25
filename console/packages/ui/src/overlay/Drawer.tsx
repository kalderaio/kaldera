import { useEffect, useId, useRef, type ReactNode, type RefObject } from "react";
import { X } from "lucide-react";
import { format } from "@openkaldera/i18n";
import { uiMessages } from "../messages";
import { IconButton } from "../primitives";
import { focusables, modalStack } from "./focus";

/**
 * A non-modal side panel: the page behind stays usable (to watch the effect of a choice), so focus is not trapped.
 * On open, focus moves to `initialFocus` or the first control; Escape closes (unless a modal dialog is open on top)
 * and focus returns to `returnFocus`, else to whatever had focus when it opened.
 */
export function Drawer({
  open,
  title,
  description,
  onClose,
  children,
  footer,
  initialFocus,
  returnFocus,
  width = "28rem",
}: {
  open: boolean;
  title: string;
  description?: string;
  onClose: () => void;
  children: ReactNode;
  /** Actions pinned below the scrolling body. */
  footer?: ReactNode;
  initialFocus?: RefObject<HTMLElement | null>;
  returnFocus?: RefObject<HTMLElement | null>;
  width?: string;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const descId = useId();
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    const opener = document.activeElement as HTMLElement | null;
    const target = initialFocus?.current ?? focusables(panel.current).find((el) => !el.hasAttribute("data-close")) ?? panel.current;
    target?.focus();
    const back = returnFocus?.current ?? opener;
    return () => {
      // Return focus only if it was inside the panel (the user may have moved on to the page).
      if (back?.isConnected && (document.activeElement === document.body || panel.current?.contains(document.activeElement))) back.focus();
    };
  }, [open, initialFocus, returnFocus]);

  if (!open) return null;
  return (
    <div
      ref={panel}
      role="dialog"
      aria-modal="false"
      aria-labelledby={titleId}
      aria-describedby={description ? descId : undefined}
      tabIndex={-1}
      onKeyDown={(e) => {
        if (e.key === "Escape" && modalStack.length === 0) {
          e.stopPropagation();
          onCloseRef.current();
        }
      }}
      style={{ width }}
      className="fixed inset-y-0 end-0 z-40 flex max-w-full flex-col border-s border-line bg-surface text-start shadow-xl focus:outline-none motion-safe:animate-[drawer-in_150ms_ease-out]"
    >
      <div className="flex items-start justify-between gap-3 border-b border-line px-5 py-3">
        <div className="min-w-0 pt-1">
          <h2 id={titleId} className="type-heading break-words text-fg">
            {title}
          </h2>
          {description && (
            <p id={descId} className="type-caption mt-0.5 break-words">
              {description}
            </p>
          )}
        </div>
        <IconButton variant="ghost" label={format(uiMessages, "close")} icon={X} onClick={onClose} data-close className="-me-2" />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">{children}</div>
      {footer && <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line px-5 py-3">{footer}</div>}
    </div>
  );
}
