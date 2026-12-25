import { clsx } from "clsx";
import { Mail, MailOpen } from "lucide-react";
import { Link } from "react-router";
import { formatDateTime, useT } from "@openkaldera/i18n";
import { Badge, IconButton, type Tone } from "@openkaldera/ui";
import { notificationMessages } from "../notifications/messages";
import { severityStyle } from "../notifications/severity";
import type { Severity } from "../notifications/types";
import type { InboxItem } from "./api";
import { inboxMessages } from "./messages";
import { ALARM_SOURCES } from "./sources";

/** Alarm priorities and message types, in the bell's severities. */
const SEVERITY: Record<string, Severity> = { critical: "critical", high: "error", medium: "warning", low: "info", error: "error", warning: "warning", info: "info", success: "success" };

const STATE: Record<string, { label: "stateRaised" | "stateAcknowledged" | "stateResolved" | "stateCleared"; tone: Tone }> = {
  raised: { label: "stateRaised", tone: "bad" },
  acknowledged: { label: "stateAcknowledged", tone: "warn" },
  resolved: { label: "stateResolved", tone: "neutral" },
  cleared: { label: "stateCleared", tone: "neutral" },
};

export function InboxRow({ item, appName, onMark }: { item: InboxItem; appName: (id: string) => string; onMark: (read: boolean) => void }) {
  const t = useT(inboxMessages);
  const tn = useT(notificationMessages);
  const s = severityStyle[SEVERITY[item.severity] ?? "info"];
  const state = STATE[item.state];
  const source = ALARM_SOURCES.find((x) => x.id === item.source);
  const from = item.kind === "message" ? appName(item.source) || t("appMessage") : source ? t(source.label) : item.source;
  const titleClass = clsx("break-words text-sm", item.read ? "font-medium" : "font-semibold");
  return (
    <li className="flex items-start gap-3 px-4 py-3">
      <span className={clsx("mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full", s.soft, s.text)}>
        <s.icon aria-hidden className="size-4" />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className={clsx("text-xs font-bold uppercase tracking-wide", s.text)}>{tn(s.label)}</span>
          {!item.read && (
            <span className="flex items-center gap-1 text-xs font-medium text-accent">
              <span aria-hidden className="size-1.5 rounded-full bg-accent" />
              {t("unread")}
            </span>
          )}
          {state && <Badge tone={state.tone}>{t(state.label)}</Badge>}
          {item.kind === "alarm" && item.for_me && <Badge tone="info">{t("forMe")}</Badge>}
        </div>
        {item.href ? (
          <Link to={item.href} onClick={() => !item.read && onMark(true)} className={clsx(titleClass, "text-link hover:underline focus-visible:outline-2 focus-visible:outline-accent")}>
            {item.title}
          </Link>
        ) : (
          <p className={titleClass}>{item.title}</p>
        )}
        {item.detail && <p className="whitespace-pre-line break-words text-sm text-fg-muted">{item.detail}</p>}
        <p className="mt-0.5 text-xs text-fg-muted">
          {from} · <time dateTime={item.at}>{formatDateTime(item.at)}</time>
          {item.closed_at && <> · {t("ended", { time: formatDateTime(item.closed_at) })}</>}
        </p>
      </div>
      <IconButton
        icon={item.read ? Mail : MailOpen}
        label={t(item.read ? "markUnreadItem" : "markReadItem", { title: item.title })}
        onClick={() => onMark(!item.read)}
        className="shrink-0 max-sm:size-10"
      />
    </li>
  );
}
