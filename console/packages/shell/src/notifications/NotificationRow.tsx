import { clsx } from "clsx";
import { X } from "lucide-react";
import { Link } from "react-router";
import { formatRelative, useT } from "@openkaldera/i18n";
import { IconButton } from "@openkaldera/ui";
import { notificationMessages } from "./messages";
import { severityStyle, sourceItemLabel } from "./severity";
import type { FeedItem } from "./types";

const rowClass = "flex flex-1 items-start gap-2.5 rounded-lg px-2 py-2 text-start hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-accent";

/** One notification: severity (icon, colour and label), title, detail, source and age; a link when it has a page. */
export function NotificationRow({
  item,
  unread,
  now,
  onOpen,
  onDismiss,
}: {
  item: FeedItem;
  unread: boolean;
  now: number;
  onOpen: () => void;
  onDismiss: () => void;
}) {
  const t = useT(notificationMessages);
  const s = severityStyle[item.severity];
  const body = (
    <>
      <span className={clsx("mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full", s.soft, s.text)}>
        <s.icon aria-hidden className="size-4" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5">
          <span className={clsx("text-xs font-bold uppercase tracking-wide", s.text)}>{t(s.label)}</span>
          {unread && (
            <span className="flex items-center gap-1 text-xs text-accent">
              <span aria-hidden className="size-1.5 rounded-full bg-accent" />
              <span className="sr-only">{t("unread")}</span>
            </span>
          )}
        </span>
        <span className={clsx("block truncate text-sm", unread ? "font-semibold" : "font-medium")}>{item.title}</span>
        {item.detail && <span className="block text-xs text-fg-muted">{item.detail}</span>}
        <span className="mt-0.5 block text-xs text-fg-muted">
          {t(sourceItemLabel[item.source])}
          {Number.isFinite(item.at) && <> · {formatRelative(item.at, now)}</>}
        </span>
      </span>
    </>
  );
  return (
    <li className="flex items-start gap-1 px-1.5">
      {item.href ? (
        <Link to={item.href} className={rowClass} onClick={onOpen}>
          {body}
        </Link>
      ) : (
        <button type="button" className={clsx(rowClass, "cursor-default")} onClick={onOpen}>
          {body}
        </button>
      )}
      <IconButton icon={X} label={t("dismiss", { title: item.title })} onClick={onDismiss} className="mt-1.5 shrink-0 max-sm:size-10" />
    </li>
  );
}
