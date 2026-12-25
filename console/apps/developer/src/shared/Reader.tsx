/** A document page: the text at a readable measure, its table of contents beside it (above it on a narrow screen). */
import { useEffect, useState, type ReactNode } from "react";
import { Link, useLocation } from "react-router";
import { clsx } from "clsx";
import { ChevronDown, ListTree } from "lucide-react";
import { useT } from "@openkaldera/app-sdk";
import { Markdown } from "../markdown/Markdown";
import { headings, plain, type Block } from "../markdown/parse";
import { useBase } from "../content/useContent";
import { messages } from "../messages";
import { useScrollToHash } from "./parts";

type Entry = { id: string; text: string; level: number };

function useActive(ids: string[]): string | null {
  const [active, setActive] = useState<string | null>(null);
  const key = ids.join("|");
  useEffect(() => {
    if (typeof IntersectionObserver === "undefined" || !ids.length) return;
    const seen = new Map<string, boolean>();
    const obs = new IntersectionObserver(
      (entries) => {
        for (const e of entries) seen.set(e.target.id.slice(4), e.isIntersecting);
        const first = ids.find((id) => seen.get(id));
        if (first) setActive(first);
      },
      { rootMargin: "0px 0px -70% 0px" },
    );
    for (const id of ids) {
      const el = document.getElementById(`sec-${id}`);
      if (el) obs.observe(el);
    }
    return () => obs.disconnect();
  }, [key]);
  return active;
}

function TocList({ entries, active, search }: { entries: Entry[]; active: string | null; search: string }) {
  return (
    <ol className="space-y-0.5 border-s border-line">
      {entries.map((e) => (
        <li key={e.id}>
          <Link
            to={{ search, hash: e.id }}
            aria-current={active === e.id ? "location" : undefined}
            className={clsx(
              "-ms-px block border-s-2 py-1 pe-2 text-[0.8125rem] leading-snug",
              e.level >= 3 ? "ps-6" : "ps-3",
              active === e.id ? "border-accent font-medium text-accent" : "border-transparent text-fg-muted hover:border-line hover:text-fg",
            )}
          >
            {e.text}
          </Link>
        </li>
      ))}
    </ol>
  );
}

export function Reader({ blocks, header, aside, footer, lang }: { /** The text's language, when it may differ from the console's. */ lang?: string; blocks: Block[]; header: ReactNode; aside?: ReactNode; footer?: ReactNode }) {
  const t = useT(messages);
  const base = useBase();
  const { search } = useLocation();
  const entries: Entry[] = headings(blocks)
    .filter((h) => h.level >= 2 && h.level <= 3)
    .map((h) => ({ id: h.id, text: plain(h.text), level: h.level }));
  const active = useActive(entries.map((e) => e.id));
  useScrollToHash(true);
  return (
    <div className="grid gap-8 xl:grid-cols-[minmax(0,1fr)_16rem]">
      <div className="min-w-0">
        {header}
        {entries.length > 2 && (
          <details className="group mb-6 rounded-lg border border-line bg-surface xl:hidden">
            <summary className="flex cursor-pointer list-none items-center gap-2 px-4 py-2.5 text-sm font-medium text-fg">
              <ListTree aria-hidden className="size-4 text-fg-subtle" />
              {t("onThisPage")}
              <ChevronDown aria-hidden className="ms-auto size-4 text-fg-subtle transition-transform group-open:rotate-180" />
            </summary>
            <div className="px-4 pb-3">
              <TocList entries={entries} active={active} search={search} />
            </div>
          </details>
        )}
        <article lang={lang} className="max-w-[46rem]">
          <Markdown blocks={blocks} base={base} />
        </article>
        {footer}
      </div>
      <div className="hidden xl:block">
        <div className="sticky top-4 max-h-[calc(100vh-6rem)] space-y-6 overflow-y-auto pb-6">
          {aside}
          {entries.length > 0 && (
            <nav aria-label={t("onThisPage")}>
              <h2 className="type-eyebrow mb-2">{t("onThisPage")}</h2>
              <TocList entries={entries} active={active} search={search} />
            </nav>
          )}
        </div>
      </div>
    </div>
  );
}
