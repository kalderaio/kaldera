import { clsx } from "clsx";
import { AlertTriangle, CheckCircle2, Info, Loader2, X, XCircle } from "lucide-react";
import type { ReactNode } from "react";
import { format } from "@openkaldera/i18n";
import { uiMessages } from "./messages";

export type AlertType = "success" | "error" | "warning" | "info";

const ALERT = {
  success: { icon: CheckCircle2, box: "border-ok/40 bg-ok-soft", text: "text-ok" },
  error: { icon: XCircle, box: "border-bad/40 bg-bad-soft", text: "text-bad" },
  warning: { icon: AlertTriangle, box: "border-warn/40 bg-warn-soft", text: "text-warn" },
  info: { icon: Info, box: "border-info/40 bg-info-soft", text: "text-info" },
} as const;

/** An in-page message. Errors are announced to screen readers immediately; others politely. */
export function Alert({
  type = "info",
  header,
  children,
  action,
  onDismiss,
  announce = true,
}: {
  type?: AlertType;
  header?: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
  onDismiss?: () => void;
  /** False inside a container that is already a live region, so the message is not announced twice. */
  announce?: boolean;
}) {
  const { icon: Icon, box, text } = ALERT[type];
  return (
    <div role={announce ? (type === "error" ? "alert" : "status") : undefined} className={clsx("flex items-start gap-3 rounded-xl border px-4 py-3", box)}>
      <Icon aria-hidden className={clsx("mt-0.5 size-4 shrink-0", text)} />
      <div className="min-w-0 flex-1 break-words text-sm">
        {header && <div className="font-semibold text-fg">{header}</div>}
        {children && <div className={clsx("text-fg-muted", header && "mt-0.5")}>{children}</div>}
      </div>
      {action && <div className="shrink-0">{action}</div>}
      {onDismiss && (
        <button type="button" onClick={onDismiss} aria-label={format(uiMessages, "dismiss")} className="-my-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg text-fg-muted hover:bg-fg/10 hover:text-fg">
          <X aria-hidden className="size-4" />
        </button>
      )}
    </div>
  );
}

export type FlashItem = { id: string; type: AlertType; header: string; content?: ReactNode; dismissible?: boolean };

/** Stack of notifications at the top of the content area. */
export function FlashbarStack({ items, onDismiss }: { items: FlashItem[]; onDismiss: (id: string) => void }) {
  // The live region stays mounted while empty, so the first message is announced too.
  return (
    <div aria-live="polite" aria-relevant="additions" className="flex flex-col gap-2 empty:hidden">
      {items.map((it) => (
        <Alert key={it.id} announce={false} type={it.type} header={it.header} onDismiss={it.dismissible === false ? undefined : () => onDismiss(it.id)}>
          {it.content}
        </Alert>
      ))}
    </div>
  );
}

export function Spinner({ size = "normal", label }: { size?: "normal" | "large"; label?: string }) {
  return (
    <span role={label ? "status" : undefined} className="inline-flex items-center gap-2 text-sm text-fg-muted">
      <Loader2 aria-hidden className={clsx("animate-spin motion-reduce:animate-none", size === "large" ? "size-6" : "size-4")} />
      {label}
    </span>
  );
}
