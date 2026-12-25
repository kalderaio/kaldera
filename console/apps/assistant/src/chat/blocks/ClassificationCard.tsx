import { Link } from "react-router";
import { ExternalLink, Shapes } from "lucide-react";
import { useLocale, useT } from "@openkaldera/app-sdk";
import type { Citation, ClassificationBlock } from "../../contract_gen";
import { assistantMessages } from "../../messages";

const route = (href: string | undefined) => (href && href.startsWith("/") && !href.startsWith("//") ? href : null);
const DOTS = { likely: 3, possible: 2, unlikely: 1 } as const;

/**
 * The assistant's suggested types for the picker's event or window: candidates with their likelihood, the overall
 * confidence, and evidence that cites its sources. "Use in picker" only preselects the type; the analyst saves.
 */
export function ClassificationCard({ block, citations }: { block: ClassificationBlock; citations: Citation[] }) {
  const t = useT(assistantMessages);
  const locale = useLocale();
  const numbers = new Map(citations.map((c, i) => [c.handle, { c, n: i + 1 }]));
  const name = (c: ClassificationBlock["candidates"][number]) => (locale === "id" ? c.name?.id || c.name?.en : c.name?.en || c.name?.id) || c.code;
  const open = route(block.open);
  return (
    <section aria-label={t("kind_classification")} className="rounded-lg border border-line bg-surface-2/60 px-3 py-2">
      <div className="flex items-center gap-2">
        <Shapes aria-hidden className="size-4 shrink-0 text-fg-muted" />
        <h3 className="flex-1 text-sm font-semibold text-fg">{t("kind_classification")}</h3>
        <span className="rounded bg-surface px-1.5 py-0.5 text-xs text-fg-muted">{t("classificationConfidence", { confidence: t(`confidence_${block.confidence}`) })}</span>
      </div>
      <ol className="mt-1.5 flex flex-col gap-1">
        {block.candidates.map((c, i) => {
          const use = route(c.use);
          return (
            <li key={c.code} className="flex items-center gap-2 text-sm">
              <span className="w-4 text-xs tabular-nums text-fg-subtle">{i + 1}</span>
              <span className="font-mono text-xs font-semibold text-fg">{c.code}</span>
              <span className="min-w-0 flex-1 truncate text-fg">{name(c)}</span>
              <span className="text-xs text-fg-muted">{t(`likelihood_${c.likelihood}`)}</span>
              <span aria-hidden className="flex gap-0.5">
                {[1, 2, 3].map((d) => (
                  <span key={d} className={d <= DOTS[c.likelihood] ? "size-1.5 rounded-full bg-accent" : "size-1.5 rounded-full bg-line"} />
                ))}
              </span>
              {use && (
                <Link
                  to={use}
                  aria-label={t("useInPickerType", { type: name(c) })}
                  className="rounded border border-line px-1.5 py-0.5 text-xs font-medium text-link hover:bg-surface focus-visible:outline-2 focus-visible:outline-accent"
                >
                  {t("useInPicker")}
                </Link>
              )}
            </li>
          );
        })}
      </ol>
      <ul className="mt-2 flex list-disc flex-col gap-0.5 ps-4 text-xs text-fg">
        {block.evidence.map((e, i) => (
          <li key={i}>
            {e.text}
            {e.cite.map((h) => {
              const hit = numbers.get(h);
              const to = hit && route(hit.c.href);
              if (!hit || !to) return null;
              return (
                <Link
                  key={h}
                  to={to}
                  aria-label={t("citeLink", { n: hit.n, label: hit.c.label })}
                  title={hit.c.label}
                  className="ms-1 inline-flex min-w-5 items-center justify-center rounded bg-accent-soft px-1 text-xs font-semibold text-accent hover:underline focus-visible:outline-2 focus-visible:outline-accent"
                >
                  {hit.n}
                </Link>
              );
            })}
          </li>
        ))}
      </ul>
      {block.caveats && block.caveats.length > 0 && (
        <ul aria-label={t("classificationCaveats")} className="mt-1.5 flex flex-col gap-0.5 text-xs text-warn">
          {block.caveats.map((c, i) => (
            <li key={i}>{c}</li>
          ))}
        </ul>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
        <p className="flex-1 text-xs text-fg-muted">{t("classificationNote")}</p>
        {open && (
          <Link to={open} className="flex items-center gap-1 text-xs font-medium text-link hover:underline focus-visible:outline-2 focus-visible:outline-accent">
            {t("openInPicker")}
            <ExternalLink aria-hidden className="size-3" />
          </Link>
        )}
      </div>
    </section>
  );
}
