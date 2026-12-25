import { Link, useParams } from "react-router";
import { ArrowLeft, ArrowRight, BookOpen, Clock } from "lucide-react";
import { formatNumber, useT } from "@kalderaio/app-sdk";
import { PageHeader } from "@kalderaio/ui";
import type { Guide } from "../content/library";
import { useBase, useDeveloper } from "../content/useContent";
import { headings } from "../markdown/parse";
import { messages } from "../messages";
import { BackLink, NotFound, WithContent, useScrollToHash } from "../shared/parts";
import { Reader } from "../shared/Reader";

export const minutes = (words: number) => Math.max(1, Math.round(words / 200));

function GuideCard({ g, n }: { g: Guide; n: number }) {
  const t = useT(messages);
  const sections = headings(g.blocks).filter((h) => h.level === 2).length;
  return (
    <Link to={g.id} className="group flex min-w-0 flex-col rounded-xl border border-line bg-surface p-5 shadow-card transition-colors hover:border-accent/60">
      <div className="flex items-center gap-3">
        <span aria-hidden className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-accent-soft font-mono text-sm font-bold text-accent">
          {String(n).padStart(2, "0")}
        </span>
        <h2 className="type-subheading min-w-0 text-fg group-hover:text-accent">{g.title}</h2>
      </div>
      <p className="mt-3 line-clamp-3 flex-1 text-sm text-fg-muted">{g.blurb}</p>
      <div className="mt-4 flex flex-wrap gap-x-4 gap-y-1 text-xs text-fg-subtle">
        <span className="inline-flex items-center gap-1">
          <Clock aria-hidden className="size-3.5" />
          {t("readingTime", { minutes: minutes(g.words) })}
        </span>
        <span className="inline-flex items-center gap-1">
          <BookOpen aria-hidden className="size-3.5" />
          {t("sectionCount", { count: sections })}
        </span>
      </div>
    </Link>
  );
}

export function GuidesPage() {
  const t = useT(messages);
  useScrollToHash(useDeveloper().isSuccess);
  return (
    <WithContent>
      {(dev) => (
        <>
          <PageHeader title={t("guidesTitle")} description={t("guidesDescription", { count: dev.guides.length })} />
          <div className="space-y-8">
            {dev.sections.map((s) => (
              <section key={s.id} aria-labelledby={`sec-${s.id}`}>
                <h2 id={`sec-${s.id}`} className="type-heading mb-3 scroll-mt-4 text-fg">
                  {s.title}
                  <span className="ms-2 text-sm font-normal text-fg-muted">{formatNumber(s.guides.length)}</span>
                </h2>
                <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
                  {s.guides.map((g, i) => (
                    <GuideCard key={g.id} g={g} n={i + 1} />
                  ))}
                </div>
              </section>
            ))}
          </div>
        </>
      )}
    </WithContent>
  );
}

export function GuidePage() {
  const t = useT(messages);
  const base = useBase();
  const { section, id: name = "" } = useParams();
  const id = section ? `${section}/${name}` : name;
  return (
    <WithContent>
      {(dev) => {
        const i = dev.guides.findIndex((g) => g.id === id);
        const g = dev.guides[i];
        if (!g) return <NotFound what={id} back={`${base}/guides`} backLabel={t("guidesTitle")} />;
        const prev = dev.guides[i - 1];
        const next = dev.guides[i + 1];
        const title = g.blocks.findIndex((b) => b.kind === "heading");
        const body = g.blocks[title]?.kind === "heading" && (g.blocks[title] as { level: number }).level === 1 ? g.blocks.filter((_, j) => j !== title) : g.blocks;
        return (
          <Reader
            blocks={body}
            header={
              <>
                <BackLink to={`${base}/guides${g.section ? `#${g.section}` : ""}`} label={dev.sections.find((s) => s.id === g.section)?.title ?? t("guidesTitle")} />
                <PageHeader title={g.title} description={g.blurb} />
                <p className="-mt-4 mb-6 flex items-center gap-1.5 text-xs text-fg-subtle">
                  <Clock aria-hidden className="size-3.5" />
                  {t("readingTimeWords", { minutes: minutes(g.words), words: formatNumber(g.words) })}
                </p>
              </>
            }
            footer={
              <nav aria-label={t("guideNavigation")} className="mt-12 grid max-w-[46rem] gap-3 border-t border-line pt-6 sm:grid-cols-2">
                {prev ? (
                  <Link to={`${base}/guides/${prev.id}`} className="group rounded-lg border border-line p-4 hover:border-accent/60">
                    <span className="flex items-center gap-1 text-xs text-fg-muted">
                      <ArrowLeft aria-hidden className="size-3.5" />
                      {t("previous")}
                    </span>
                    <span className="mt-1 block font-medium text-fg group-hover:text-accent">{prev.title}</span>
                  </Link>
                ) : (
                  <span />
                )}
                {next && (
                  <Link to={`${base}/guides/${next.id}`} className="group rounded-lg border border-line p-4 text-end hover:border-accent/60">
                    <span className="flex items-center justify-end gap-1 text-xs text-fg-muted">
                      {t("next")}
                      <ArrowRight aria-hidden className="size-3.5" />
                    </span>
                    <span className="mt-1 block font-medium text-fg group-hover:text-accent">{next.title}</span>
                  </Link>
                )}
              </nav>
            }
          />
        );
      }}
    </WithContent>
  );
}
