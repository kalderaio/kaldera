/** The glossary: an A–Z strip to jump with, a filter, and the terms as a definition list. */
import { useMemo, useState } from "react";
import clsx from "clsx";
import { useLocale, useT } from "@openkaldera/app-sdk";
import { Card, inputClass, PageHeader } from "@openkaldera/ui";
import { GLOSSARY } from "../content/glossary";
import { pick } from "../content/types";
import { helpMessages } from "../messages";
import { normalise } from "../search";
import { termAnchor } from "../shared/useEntries";

export function GlossaryPage() {
  const t = useT(helpMessages);
  const locale = useLocale();
  const [q, setQ] = useState("");
  const terms = useMemo(() => {
    const n = normalise(q.trim());
    return [...GLOSSARY]
      .sort((a, b) => a.term.localeCompare(b.term))
      .filter((x) => !n || normalise(`${x.term} ${x.aka ?? ""} ${pick(x.definition, locale)}`).includes(n));
  }, [q, locale]);
  const letters = [...new Set(terms.map((x) => x.term[0]!.toUpperCase()))];
  return (
    <>
      <PageHeader title={t("glossaryTitle")} description={t("glossaryLead")} />
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <input type="search" className={clsx(inputClass, "w-64")} aria-label={t("glossaryFilter")} placeholder={t("glossaryFilter")} value={q} onChange={(e) => setQ(e.target.value)} />
        <nav aria-label="A–Z" className="flex flex-wrap gap-1">
          {letters.map((l) => (
            <a key={l} href={`#letter-${l}`} className="inline-flex size-7 items-center justify-center rounded-md text-sm font-semibold text-link hover:bg-surface-2">
              {l}
            </a>
          ))}
        </nav>
      </div>
      <Card>
        <dl className="divide-y divide-line">
          {terms.map((x, i) => {
            const first = i === 0 || terms[i - 1]!.term[0]!.toUpperCase() !== x.term[0]!.toUpperCase();
            return (
              <div key={x.term} id={termAnchor(x.term)} className="grid gap-1 px-4 py-3 target:bg-accent-soft sm:grid-cols-[14rem_1fr] sm:gap-4">
                <dt className="text-sm font-semibold text-fg" id={first ? `letter-${x.term[0]!.toUpperCase()}` : undefined}>
                  {x.term}
                  {x.aka && <span className="block text-xs font-normal text-fg-muted">{x.aka}</span>}
                </dt>
                <dd className="text-sm text-fg">{pick(x.definition, locale)}</dd>
              </div>
            );
          })}
        </dl>
      </Card>
    </>
  );
}
