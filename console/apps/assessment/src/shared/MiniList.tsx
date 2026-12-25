/** A few assessments as compact linked rows: period, kind, status, the proposed level, the author. */
import { Link } from "react-router";
import { useLocale, useT } from "@openkaldera/app-sdk";
import type { Assessment } from "../api/schemas";
import { LevelBadge } from "../levels/LevelBadge";
import { assessmentMessages } from "../messages";
import { useAppPath } from "./context";
import { periodText } from "./format";
import { KindLabel, StatusPill } from "./pills";

export function MiniList({ items, empty }: { items: Assessment[]; empty: string }) {
  const t = useT(assessmentMessages);
  const locale = useLocale();
  const path = useAppPath();
  if (!items.length) return <p className="px-4 py-6 text-center text-sm text-fg-muted">{empty}</p>;
  return (
    <ul className="divide-y divide-line">
      {items.map((a) => (
        <li key={a.id}>
          <Link to={path(`reports/${a.id}`)} className="flex items-center gap-3 px-4 py-2.5 hover:bg-surface-2 focus-visible:bg-surface-2 focus-visible:outline-none">
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-semibold text-fg">{periodText(a, locale)}</span>
              <span className="flex items-center gap-2">
                <KindLabel kind={a.kind} />
                <span className="truncate text-xs text-fg-muted">{t("byAuthor", { author: a.author || "–" })}</span>
              </span>
            </span>
            {a.level && <LevelBadge level={a.level} size="sm" />}
            <StatusPill status={a.status} />
          </Link>
        </li>
      ))}
    </ul>
  );
}
