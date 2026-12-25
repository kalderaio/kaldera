import { clsx } from "clsx";
import { AlertTriangle, CheckCircle2, Info, Loader2, MinusCircle, XCircle } from "lucide-react";
import { format } from "@openkaldera/i18n";
import { uiMessages } from "../messages";
import type { ReactNode } from "react";

/** Connection state of a field device or agent: the states the device service reports. */
export type StationStatus = "online" | "offline" | "never_seen";

const TONES = {
  ok: "bg-ok-soft text-ok",
  warn: "bg-warn-soft text-warn",
  bad: "bg-bad-soft text-bad",
  info: "bg-info-soft text-info",
  neutral: "bg-surface-2 text-fg-muted",
} as const;

export type Tone = keyof typeof TONES;

export function Badge({ tone = "neutral", children }: { tone?: Tone; children: ReactNode }) {
  return (
    <span className={clsx("inline-flex max-w-full items-center gap-1.5 whitespace-nowrap rounded-md px-2 py-0.5 text-xs font-medium", TONES[tone])}>
      {children}
    </span>
  );
}

/** Status as an icon and a label. Colour is never the only signal. */
export function StatusIndicator({ status }: { status: StationStatus }) {
  const map = {
    online: { icon: CheckCircle2, cls: "text-ok", key: "statusOnline" },
    offline: { icon: XCircle, cls: "text-bad", key: "statusOffline" },
    never_seen: { icon: MinusCircle, cls: "text-fg-muted", key: "statusNeverSeen" },
  } as const;
  const { icon: Icon, cls, key } = map[status];
  const label = format(uiMessages, key);
  return (
    <span className={clsx("inline-flex items-center gap-1.5 whitespace-nowrap text-sm", cls)}>
      <Icon aria-hidden className="size-4 shrink-0" />
      {label}
    </span>
  );
}

export const StatusBadge = StatusIndicator;

/** Generic status with an icon, for services and checks. */
export function Status({ tone, children }: { tone: "ok" | "bad" | "warn" | "neutral" | "info" | "pending"; children: ReactNode }) {
  const map = {
    ok: { icon: CheckCircle2, cls: "text-ok", spin: false },
    bad: { icon: XCircle, cls: "text-bad", spin: false },
    warn: { icon: AlertTriangle, cls: "text-warn", spin: false },
    neutral: { icon: MinusCircle, cls: "text-fg-muted", spin: false },
    info: { icon: Info, cls: "text-info", spin: false },
    // Only a check in progress spins. Static icons never animate.
    pending: { icon: Loader2, cls: "text-fg-muted", spin: true },
  } as const;
  const { icon: Icon, cls, spin } = map[tone];
  return (
    <span className={clsx("inline-flex items-center gap-1.5 whitespace-nowrap text-sm", cls)}>
      <Icon aria-hidden className={clsx("size-4 shrink-0", spin && "animate-spin motion-reduce:animate-none")} />
      {children}
    </span>
  );
}
