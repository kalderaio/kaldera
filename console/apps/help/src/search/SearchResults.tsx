/** Search hits: kind, title and a snippet around the match; each opens its page. */
import { Link } from "react-router";
import { BookOpen, ClipboardList, HelpCircle, Spline, Type, type LucideIcon } from "lucide-react";
import { useT } from "@openkaldera/app-sdk";
import { helpMessages } from "../messages";
import type { EntryKind, Hit } from "./index";

const KIND: Record<EntryKind, { icon: LucideIcon; label: "kindGuide" | "kindEvent" | "kindRunbook" | "kindTerm" | "kindApp" }> = {
  guide: { icon: BookOpen, label: "kindGuide" },
  event: { icon: Spline, label: "kindEvent" },
  runbook: { icon: ClipboardList, label: "kindRunbook" },
  term: { icon: Type, label: "kindTerm" },
  app: { icon: HelpCircle, label: "kindApp" },
};

export function SearchResults({ hits, q }: { hits: Hit[]; q: string }) {
  const t = useT(helpMessages);
  if (hits.length === 0) return <p className="rounded-xl border border-dashed border-line px-4 py-6 text-center text-sm text-fg-muted">{t("searchNone", { q })}</p>;
  return (
    <section aria-label={t("searchResults", { count: hits.length })}>
      <p role="status" className="mb-2 text-xs text-fg-muted">{t("searchResults", { count: hits.length })}</p>
      <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface">
        {hits.map(({ entry, snippet }) => {
          const k = KIND[entry.kind];
          return (
            <li key={`${entry.kind}:${entry.id}`}>
              <Link to={entry.path} className="flex gap-3 px-4 py-3 hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-accent">
                <k.icon aria-hidden className="mt-0.5 size-4 shrink-0 text-fg-muted" />
                <span className="min-w-0">
                  <span className="block text-sm font-semibold text-fg">{entry.title}</span>
                  <span className="block text-xs text-fg-subtle">{t(k.label)}</span>
                  <span className="mt-0.5 line-clamp-2 block text-sm text-fg-muted">{snippet}</span>
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
