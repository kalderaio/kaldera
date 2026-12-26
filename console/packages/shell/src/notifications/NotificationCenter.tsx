import { useCallback, useEffect, useRef, useState } from "react";
import { clsx } from "clsx";
import { Bell, BellRing } from "lucide-react";
import { Link } from "react-router";
import { format, useT } from "@openkaldera/i18n";
import { inboxMessages } from "../inbox/messages";
import { desktopState, toggleDesktop, useDesktopAnnouncements, type DesktopState } from "./browserNotify";
import { DesktopToggle } from "./DesktopToggle";
import { notificationMessages } from "./messages";
import { NotificationRow } from "./NotificationRow";
import { severityStyle, sourceLabel } from "./severity";
import { SourceFilter } from "./SourceFilter";
import type { AppMessage, Source } from "./types";
import { useFeed } from "./useFeed";
import { useUnread } from "./useUnread";

/**
 * The bell and its panel: one feed of alerts, incidents, stations and app messages. The panel is a non-modal
 * dialog: Escape or a click outside closes it.
 */
export function NotificationCenter({ appMessages, chromeIconClass }: { appMessages: AppMessage[]; chromeIconClass: string }) {
  const t = useT(notificationMessages);
  const ti = useT(inboxMessages);
  const { feed, failed, loaded } = useFeed(appMessages);
  const unread = useUnread(feed);
  const [desktop, setDesktop] = useState<DesktopState>(desktopState);
  useDesktopAnnouncements(feed, loaded, desktop === "on", (x) => `${format(notificationMessages, severityStyle[x.severity].label)}: ${x.title}`);

  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState<Source | "all">("all");
  const root = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const close = useCallback((focusButton: boolean) => {
    setOpen(false);
    if (focusButton) button.current?.focus();
  }, []);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) close(false);
    };
    document.addEventListener("mousedown", onDown);
    requestAnimationFrame(() => panel.current?.querySelector<HTMLElement>("button:not([disabled]), a")?.focus());
    return () => document.removeEventListener("mousedown", onDown);
  }, [open, close]);

  const list = filter === "all" ? unread.shown : unread.shown.filter((x) => x.source === filter);
  const { count, urgent } = unread.badge;
  const now = Date.now();

  return (
    <div className="relative" ref={root}>
      <button
        ref={button}
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? "notification-centre" : undefined}
        aria-label={urgent ? t("bellLabelUrgent", { count }) : t("bellLabel", { count })}
        className={chromeIconClass}
      >
        {urgent ? <BellRing aria-hidden className="size-4" /> : <Bell aria-hidden className="size-4" />}
        {count > 0 && (
          <span
            aria-hidden
            className={clsx(
              "absolute -end-0.5 -top-0.5 max-sm:end-0.5 max-sm:top-1 flex min-w-4 items-center justify-center rounded-full px-1 text-xs font-semibold text-white tabular-nums",
              urgent ? "bg-bad" : "bg-brand",
            )}
          >
            {count > 99 ? "99+" : count}
          </span>
        )}
      </button>
      {open && (
        <div
          ref={panel}
          id="notification-centre"
          role="dialog"
          aria-modal="false"
          aria-label={t("notifications")}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              close(true);
            }
          }}
          className="absolute end-0 top-10 z-40 flex max-h-[min(36rem,calc(100vh-4rem))] w-[26rem] flex-col rounded-xl border border-line bg-surface text-fg shadow-xl max-sm:fixed max-sm:inset-x-0 max-sm:top-12 max-sm:max-h-[calc(100dvh-3rem)] max-sm:w-auto max-sm:rounded-none max-sm:border-x-0"
        >
          <div className="flex items-center justify-between gap-2 border-b border-line px-3 py-2">
            <h2 className="text-sm font-semibold">{t("notifications")}</h2>
            <button
              type="button"
              onClick={unread.markAllRead}
              disabled={count === 0}
              className="rounded-md px-2 py-1 text-xs font-semibold text-link hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-accent disabled:cursor-default disabled:text-fg-subtle disabled:hover:bg-transparent"
            >
              {t("markAllRead")}
            </button>
          </div>
          <SourceFilter items={unread.shown} value={filter} onChange={setFilter} />
          {failed.length > 0 && (
            <p className="border-b border-line bg-warn-soft px-3 py-1.5 text-xs text-warn">{t("unavailable", { sources: failed.map((s) => t(sourceLabel[s])).join(", ") })}</p>
          )}
          <ul className="min-h-0 flex-1 overflow-y-auto" aria-label={t("notifications")}>
            {list.length === 0 && <li className="px-3 py-6 text-center text-sm text-fg-muted">{filter === "all" ? t("emptyAll") : t("emptyFiltered")}</li>}
            {list.map((x) => (
              <NotificationRow
                key={x.id}
                item={x}
                unread={unread.isUnread(x)}
                now={now}
                onOpen={() => {
                  unread.markRead(x);
                  if (x.href) close(false);
                }}
                onDismiss={() => unread.dismiss(x)}
              />
            ))}
          </ul>
          <Link
            to="/inbox"
            onClick={() => close(false)}
            className="border-t border-line px-3 py-2 text-center text-sm font-semibold text-link hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-accent"
          >
            {ti("openInbox")}
          </Link>
          <DesktopToggle state={desktop} onToggle={() => void toggleDesktop(desktop).then(setDesktop)} />
        </div>
      )}
    </div>
  );
}
