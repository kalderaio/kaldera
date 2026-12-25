import { clsx } from "clsx";
import {
  ArrowDown, ArrowUp, ChevronsUp, ClipboardCheck, Circle, CircleCheck, CircleDot, CircleSlash, Compass, Database, FileText, Hammer, HardHat, ListTodo, Minus, Wrench,
  type LucideIcon,
} from "lucide-react";
import { initialsOf, useAvatarUrl, useAvatarVersions } from "@openkaldera/sdk";
import type { Tone } from "@openkaldera/ui";
import type { Priority, TaskKind, TaskStatus } from "../model/domain";
import { usePT } from "./text";
import { usePeople } from "./usePlanner";

export const STATUS_TONE: Record<TaskStatus, Tone> = { todo: "neutral", in_progress: "info", blocked: "bad", done: "ok" };
export const STATUS_ICON: Record<TaskStatus, LucideIcon> = { todo: Circle, in_progress: CircleDot, blocked: CircleSlash, done: CircleCheck };
export const STATUS_TEXT: Record<TaskStatus, string> = { todo: "text-fg-muted", in_progress: "text-info", blocked: "text-bad", done: "text-ok" };
export const STATUS_FILL: Record<TaskStatus, string> = { todo: "var(--c-fg-subtle)", in_progress: "var(--c-info)", blocked: "var(--c-bad)", done: "var(--c-ok)" };

export const KIND_ICON: Record<TaskKind, LucideIcon> = {
  task: ListTodo, field_survey: Compass, maintenance: Wrench, inspection: ClipboardCheck, installation: HardHat, repair: Hammer, data_processing: Database, admin: FileText,
};

const PRIORITY_ICON: Record<Priority, LucideIcon> = { urgent: ChevronsUp, high: ArrowUp, normal: Minus, low: ArrowDown };
const PRIORITY_TEXT: Record<Priority, string> = { urgent: "text-bad", high: "text-warn", normal: "text-fg-subtle", low: "text-fg-subtle" };

/** A status as icon and word; colour is never the only signal. */
export function StatusPill({ status, compact }: { status: TaskStatus; compact?: boolean }) {
  const t = usePT();
  const Icon = STATUS_ICON[status];
  return (
    <span className={clsx("inline-flex items-center gap-1.5 whitespace-nowrap text-sm", STATUS_TEXT[status])}>
      <Icon aria-hidden className="size-4 shrink-0" />
      {compact ? <span className="sr-only">{t(`status_${status}`)}</span> : t(`status_${status}`)}
    </span>
  );
}

export function PriorityMark({ priority, withText }: { priority: Priority; withText?: boolean }) {
  const t = usePT();
  const Icon = PRIORITY_ICON[priority];
  if (priority === "normal" && !withText) return null;
  return (
    <span className={clsx("inline-flex items-center gap-1 text-xs font-medium", PRIORITY_TEXT[priority])} title={t(`priority_${priority}`)}>
      <Icon aria-hidden className="size-3.5 shrink-0" />
      {withText ? t(`priority_${priority}`) : <span className="sr-only">{t(`priority_${priority}`)}</span>}
    </span>
  );
}

export function KindTag({ kind }: { kind: TaskKind }) {
  const t = usePT();
  const Icon = KIND_ICON[kind];
  return (
    <span className="inline-flex items-center gap-1 whitespace-nowrap text-xs text-fg-muted">
      <Icon aria-hidden className="size-3.5 shrink-0" />
      {t(`kind_${kind}`)}
    </span>
  );
}

const AVATAR_TONES = ["bg-accent-soft text-accent", "bg-teal-soft text-teal", "bg-info-soft text-info", "bg-warn-soft text-warn", "bg-ok-soft text-ok"];
const toneOf = (s: string) => AVATAR_TONES[[...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % AVATAR_TONES.length]!;

/** A picture, or initials without one, that names the person on hover and to screen readers; `decorative` where the name is written beside them. */
export function Avatar({ email, size = "sm", decorative }: { email: string; size?: "xs" | "sm" | "md"; decorative?: boolean }) {
  const { emails, nameOf } = usePeople();
  const picture = useAvatarUrl(email, useAvatarVersions(emails).get(email.toLowerCase()));
  const name = nameOf(email);
  return (
    <span
      title={name}
      className={clsx(
        "inline-flex shrink-0 select-none items-center justify-center rounded-full font-semibold ring-2 ring-surface",
        size === "xs" ? "size-6 text-xs" : size === "sm" ? "size-7 text-xs" : "size-8 text-xs",
        toneOf(email),
      )}
    >
      {picture ? <img src={picture} alt="" className="size-full rounded-full object-cover" /> : <span aria-hidden>{initialsOf(name.includes(" ") ? name.replace(/\s+/g, ".") : email)}</span>}
      {!decorative && <span className="sr-only">{name}</span>}
    </span>
  );
}

export function AvatarStack({ emails, max = 3, size = "sm" }: { emails: string[]; max?: number; size?: "xs" | "sm" | "md" }) {
  const t = usePT();
  if (emails.length === 0) return <span className="text-xs text-fg-subtle">{t("unassigned")}</span>;
  return (
    <span className="flex w-fit items-center -space-x-0.5">
      {emails.slice(0, max).map((e) => (
        <Avatar key={e} email={e} size={size} />
      ))}
      {emails.length > max && <span className="ps-2.5 text-xs text-fg-muted">{t("plusMore", { count: emails.length - max })}</span>}
    </span>
  );
}

export function PersonLabel({ email }: { email: string }) {
  const { nameOf } = usePeople();
  return (
    <span className="inline-flex min-w-0 items-center gap-2">
      <Avatar email={email} size="xs" decorative />
      <span className="truncate">{nameOf(email)}</span>
    </span>
  );
}

/** A thin progress bar; the numbers beside it carry the meaning. */
export function Meter({ value, tone = "ok", label }: { value: number; tone?: "ok" | "info" | "warn" | "bad"; label: string }) {
  const fill = { ok: "bg-ok", info: "bg-accent", warn: "bg-warn", bad: "bg-bad" }[tone];
  const pct = Math.round(Math.max(0, Math.min(1, value)) * 100);
  return (
    <span role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} className="block h-1.5 w-full overflow-hidden rounded-full bg-surface-2">
      <span className={clsx("block h-full rounded-full", fill)} style={{ width: `${pct}%` }} />
    </span>
  );
}
