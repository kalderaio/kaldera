import { clsx } from "clsx";
import { AlertTriangle, Info, Mail, MessageCircle, MessageSquareText, Send, Siren, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { Status } from "@openkaldera/ui";
import type { BroadcastStatus, ChannelKind, GroupColour, Priority, RecipientStatus, Stats } from "../api/schemas";
import { useBT } from "../text";

export const CHANNEL_ICON: Record<ChannelKind, LucideIcon> = { whatsapp: MessageCircle, email: Mail, sms: MessageSquareText, telegram: Send };
/** One hue per channel, for charts and legends that compare channels. */
export const CHANNEL_HUE: Record<ChannelKind, string> = { whatsapp: "#1f9d55", email: "#3b5bdb", sms: "#c27c0e", telegram: "#1b8fbf" };

export function ChannelName({ channel, className }: { channel: ChannelKind; className?: string }) {
  const t = useBT();
  const Icon = CHANNEL_ICON[channel];
  return (
    <span className={clsx("inline-flex items-center gap-1.5 whitespace-nowrap", className)}>
      <Icon aria-hidden className="size-4 shrink-0" style={{ color: CHANNEL_HUE[channel] }} />
      {t(`ch_${channel}`)}
    </span>
  );
}

export function ChannelIcons({ channels }: { channels: ChannelKind[] }) {
  const t = useBT();
  return (
    <span className="inline-flex items-center gap-1" role="img" aria-label={channels.map((c) => t(`ch_${c}`)).join(", ")}>
      {channels.map((c) => {
        const Icon = CHANNEL_ICON[c];
        return <Icon key={c} aria-hidden className="size-4" style={{ color: CHANNEL_HUE[c] }} />;
      })}
    </span>
  );
}

const PRIORITY: Record<Priority, { icon: LucideIcon; cls: string }> = {
  routine: { icon: Info, cls: "bg-surface-2 text-fg-muted" },
  advisory: { icon: Info, cls: "bg-info-soft text-info" },
  warning: { icon: AlertTriangle, cls: "bg-warn-soft text-warn" },
  emergency: { icon: Siren, cls: "bg-bad text-bad-fg" },
};

/** Priority as a shape, a word and a colour, strongest for an emergency. */
export function PriorityBadge({ priority, size = "sm" }: { priority: Priority; size?: "sm" | "md" }) {
  const t = useBT();
  const p = PRIORITY[priority];
  const Icon = p.icon;
  return (
    <span className={clsx("inline-flex items-center gap-1 whitespace-nowrap rounded-md font-semibold uppercase tracking-wide", p.cls, size === "md" ? "px-2.5 py-1 text-xs" : "px-1.5 py-0.5 text-xs")}>
      <Icon aria-hidden className={size === "md" ? "size-3.5" : "size-3"} />
      {t(`pr_${priority}`)}
    </span>
  );
}

const STATUS_TONE: Record<BroadcastStatus, "ok" | "bad" | "warn" | "neutral" | "info" | "pending"> = {
  draft: "neutral",
  pending_approval: "warn",
  approved: "info",
  scheduled: "info",
  sending: "pending",
  sent: "ok",
  cancelled: "neutral",
  failed: "bad",
};

export function BroadcastStatusBadge({ status }: { status: BroadcastStatus }) {
  const t = useBT();
  return <Status tone={STATUS_TONE[status]}>{t(`st_${status}`)}</Status>;
}

export const RECIPIENT_TONE: Record<RecipientStatus, "ok" | "bad" | "warn" | "neutral" | "info" | "pending"> = {
  queued: "neutral",
  sent: "info",
  delivered: "ok",
  read: "ok",
  failed: "bad",
  cancelled: "neutral",
};

export function RecipientStatusBadge({ status, channel }: { status: RecipientStatus; channel: ChannelKind }) {
  const t = useBT();
  return <Status tone={RECIPIENT_TONE[status]}>{status === "read" && channel === "email" ? t("rs_read_email") : t(`rs_${status}`)}</Status>;
}

export const GROUP_HEX: Record<GroupColour, string> = {
  slate: "#64748b",
  red: "#dc2626",
  orange: "#ea580c",
  amber: "#d97706",
  green: "#16a34a",
  teal: "#0d9488",
  blue: "#2563eb",
  violet: "#7c3aed",
  pink: "#db2777",
};

export function GroupDot({ colour, className }: { colour: GroupColour; className?: string }) {
  return <span aria-hidden className={clsx("inline-block size-2.5 shrink-0 rounded-full", className)} style={{ background: GROUP_HEX[colour] }} />;
}

export function GroupChip({ name, colour, dynamic }: { name: string; colour: GroupColour; dynamic?: boolean }) {
  return (
    <span
      className={clsx("inline-flex max-w-full items-center gap-1.5 whitespace-nowrap rounded-full border px-2 py-0.5 text-xs text-fg", dynamic && "border-dashed")}
      style={{ background: `color-mix(in srgb, ${GROUP_HEX[colour]} 12%, transparent)`, borderColor: `color-mix(in srgb, ${GROUP_HEX[colour]} 40%, transparent)` }}
    >
      <GroupDot colour={colour} className="size-2" />
      <span className="truncate">{name}</span>
    </span>
  );
}

const AVATAR_HUES = ["#3b5bdb", "#0c8f6a", "#c2410c", "#7c3aed", "#be185d", "#0369a1", "#4d7c0f", "#a16207"];

export function initials(name: string): string {
  const words = name
    .replace(/^(ibu|bu|pak|bapak|dr\.|akp|iptu|bripka)\s+/i, "")
    .split(/\s+/)
    .filter(Boolean);
  return ((words[0]?.[0] ?? "?") + (words.length > 1 ? words[words.length - 1]![0]! : "")).toUpperCase();
}

export function Avatar({ name, size = "md" }: { name: string; size?: "sm" | "md" | "lg" }) {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return (
    <span
      aria-hidden
      className={clsx(
        "inline-flex shrink-0 select-none items-center justify-center rounded-full font-semibold text-white",
        size === "sm" ? "size-7 text-xs" : size === "lg" ? "size-16 text-xl" : "size-9 text-xs",
      )}
      style={{ background: AVATAR_HUES[h % AVATAR_HUES.length] }}
    >
      {initials(name)}
    </span>
  );
}

const SEG = [
  { key: "read", color: "var(--c-ok)" },
  { key: "delivered", color: "color-mix(in srgb, var(--c-ok) 55%, var(--c-surface))" },
  { key: "sent", color: "color-mix(in srgb, var(--c-accent) 45%, var(--c-surface))" },
  { key: "queued", color: "var(--c-surface-2)" },
  { key: "failed", color: "var(--c-bad)" },
  { key: "cancelled", color: "var(--c-fg-subtle)" },
] as const;

/** Where every message of a broadcast is now, as one bar: read, delivered, on its way, queued, failed. */
export function DeliveryBar({ stats, label, height = "h-2" }: { stats: Stats; label: string; height?: string }) {
  const t = useBT();
  const parts = {
    read: stats.read,
    delivered: stats.delivered - stats.read,
    sent: stats.sent - stats.delivered - stats.failed,
    queued: stats.queued,
    failed: stats.failed,
    cancelled: stats.cancelled,
  };
  const total = Math.max(1, stats.total);
  const name = `${label}: ${SEG.filter((s) => parts[s.key] > 0)
    .map((s) => `${t(`rs_${s.key}`)} ${parts[s.key]}`)
    .join(", ")}`;
  return (
    <div role="img" aria-label={name} className={clsx("flex w-full overflow-hidden rounded-full bg-surface-2", height)}>
      {SEG.map((s) => (parts[s.key] > 0 ? <span key={s.key} style={{ width: `${(100 * parts[s.key]) / total}%`, background: s.color }} /> : null))}
    </div>
  );
}

export function DeliveryLegend() {
  const t = useBT();
  return (
    <ul aria-hidden className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-fg-muted">
      {SEG.slice(0, 5).map((s) => (
        <li key={s.key} className="inline-flex items-center gap-1.5">
          <span className="inline-block size-2.5 rounded-sm border border-line" style={{ background: s.color }} />
          {t(`rs_${s.key}`)}
        </li>
      ))}
    </ul>
  );
}

/** A large figure with a label, for the top of a page: no card, so a row of them reads as one strip. */
export function Figure({ label, value, hint, tone }: { label: string; value: ReactNode; hint?: ReactNode; tone?: "ok" | "warn" | "bad" | "info" }) {
  return (
    <div className="min-w-0">
      <div className="type-eyebrow">{label}</div>
      <div className={clsx("type-figure mt-1 text-2xl", tone === "ok" ? "text-ok" : tone === "warn" ? "text-warn" : tone === "bad" ? "text-bad" : tone === "info" ? "text-info" : "text-fg")}>{value}</div>
      {hint && <div className="mt-0.5 text-xs text-fg-muted">{hint}</div>}
    </div>
  );
}


