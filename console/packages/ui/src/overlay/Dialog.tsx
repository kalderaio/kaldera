import { useEffect, useId, useRef, type ReactNode, type RefObject } from "react";
import { X } from "lucide-react";
import { format } from "@openkaldera/i18n";
import { uiMessages } from "../messages";
import { Button, ErrorState, IconButton } from "../primitives";
import { focusables, modalStack } from "./focus";

/**
 * Modal dialog: labelled by its title, focus moves inside on open (to `initialFocus`, else the first field or
 * button), Tab stays inside, Escape closes the innermost dialog only, and focus returns to the control that opened
 * it. Scrolling inside it never scrolls the page behind (overscroll-contain).
 */
export function Dialog({
  open,
  title,
  description,
  onClose,
  children,
  footer,
  size = "md",
  initialFocus,
  role = "dialog",
}: {
  open: boolean;
  title: string;
  description?: string;
  onClose: () => void;
  children?: ReactNode;
  footer?: ReactNode;
  /** sm for confirmations; md for forms; xl for viewers (a photo, a video). */
  size?: "sm" | "md" | "xl";
  initialFocus?: RefObject<HTMLElement | null>;
  /** alertdialog for a confirmation that interrupts the task. */
  role?: "dialog" | "alertdialog";
}) {
  const panel = useRef<HTMLDivElement>(null);
  const returnTo = useRef<HTMLElement | null>(null);
  const titleId = useId();
  const descId = useId();

  // The latest onClose, read by the key handler. Callers pass a new function on every render; depending on it
  // would re-run the effect on each keystroke and pull focus back to the first field.
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const initialRef = useRef(initialFocus);
  initialRef.current = initialFocus;

  useEffect(() => {
    if (!open) return;
    const token = {};
    modalStack.push(token);
    returnTo.current = document.activeElement as HTMLElement | null;
    const first = initialRef.current?.current ?? focusables(panel.current).find((el) => !el.hasAttribute("data-close"));
    (first ?? panel.current)?.focus();

    const onKey = (e: KeyboardEvent) => {
      if (modalStack[modalStack.length - 1] !== token || e.defaultPrevented) return;
      if (e.key === "Escape") {
        e.preventDefault();
        onCloseRef.current();
        return;
      }
      if (e.key !== "Tab") return;
      const items = focusables(panel.current);
      if (items.length === 0) {
        e.preventDefault();
        return;
      }
      const firstEl = items[0]!;
      const lastEl = items[items.length - 1]!;
      const inside = panel.current?.contains(document.activeElement);
      if (e.shiftKey && (document.activeElement === firstEl || !inside)) {
        e.preventDefault();
        lastEl.focus();
      } else if (!e.shiftKey && (document.activeElement === lastEl || !inside)) {
        e.preventDefault();
        firstEl.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      modalStack.splice(modalStack.indexOf(token), 1);
      if (returnTo.current?.isConnected) returnTo.current.focus();
    };
  }, [open]);

  if (!open) return null;

  const width = size === "xl" ? "max-w-5xl" : size === "sm" ? "max-w-md" : "max-w-2xl";
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto overscroll-contain bg-scrim px-4 py-10 text-start max-sm:px-2 max-sm:py-4" onMouseDown={onClose}>
      <div
        ref={panel}
        role={role}
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descId : undefined}
        tabIndex={-1}
        onMouseDown={(e) => e.stopPropagation()}
        className={`w-full ${width} rounded-xl border border-line bg-surface shadow-2xl focus:outline-none`}
      >
        <header className="flex items-start justify-between gap-4 border-b border-line px-6 py-4 max-sm:px-4">
          <div className="min-w-0">
            <h2 id={titleId} className="type-heading break-words text-fg">
              {title}
            </h2>
            {description && (
              <p id={descId} className="type-caption mt-1 break-words">
                {description}
              </p>
            )}
          </div>
          <IconButton variant="ghost" label={format(uiMessages, "close")} icon={X} data-close onClick={onClose} className="-me-2 -mt-1" />
        </header>
        {children && <div className="px-6 py-5 max-sm:px-4">{children}</div>}
        {footer && <footer className="flex flex-wrap items-center justify-end gap-2 border-t border-line px-6 py-4 max-sm:px-4">{footer}</footer>}
      </div>
    </div>
  );
}

/**
 * Asks before an action that cannot be undone. Focus starts on Cancel for a destructive action, so Enter never
 * confirms by accident; while `busy` the confirm button shows a spinner and ignores further clicks.
 */
export function ConfirmDialog({
  open,
  title,
  description,
  children,
  confirmLabel,
  cancelLabel,
  tone = "destructive",
  busy,
  error,
  confirmDisabledReason,
  secondaryAction,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  description?: string;
  children?: ReactNode;
  confirmLabel: string;
  cancelLabel?: string;
  tone?: "destructive" | "primary";
  busy?: boolean;
  /** A string is shown as is; anything else (an API error) through ErrorState, with its sign-in or network hint. */
  error?: unknown;
  /** Disables the confirm button and says why, e.g. a required reason is still empty. */
  confirmDisabledReason?: string;
  /** A third choice, between Cancel and the confirm button. */
  secondaryAction?: { label: string; onClick: () => void; busy?: boolean };
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const cancel = useRef<HTMLButtonElement>(null);
  const hasError = Boolean(error);
  return (
    <Dialog
      open={open}
      role="alertdialog"
      size="sm"
      title={title}
      description={description}
      onClose={onCancel}
      initialFocus={tone === "destructive" ? cancel : undefined}
      footer={
        <>
          <Button ref={cancel} variant="ghost" onClick={onCancel}>
            {cancelLabel ?? format(uiMessages, "cancel")}
          </Button>
          {secondaryAction && (
            <Button variant="secondary" loading={secondaryAction.busy} onClick={secondaryAction.onClick}>
              {secondaryAction.label}
            </Button>
          )}
          <Button
            variant={tone === "destructive" ? "destructive" : "primary"}
            loading={busy}
            disabled={Boolean(confirmDisabledReason)}
            disabledReason={confirmDisabledReason}
            onClick={onConfirm}
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      {(children || hasError) && (
        <div className="flex flex-col gap-3 text-sm text-fg">
          {children}
          {typeof error === "string" ? (
            error && (
              <p role="alert" className="break-words text-sm font-medium text-bad">
                {error}
              </p>
            )
          ) : (
            hasError && <ErrorState error={error} />
          )}
        </div>
      )}
    </Dialog>
  );
}
