/** One guide: its steps as a numbered track, its tips, and a button to where the work happens. */
import { Link, useParams } from "react-router";
import { ArrowRight, Lightbulb } from "lucide-react";
import { useLocale, useT } from "@openkaldera/app-sdk";
import { Card, EmptyState, linkButtonClass, PageHeader } from "@openkaldera/ui";
import { guideById } from "../content/guides";
import { pick } from "../content/types";
import { helpMessages } from "../messages";
import { BackLink } from "../shared/BackLink";

export function GuidePage() {
  const t = useT(helpMessages);
  const locale = useLocale();
  const { id = "" } = useParams();
  const g = guideById(id);
  if (!g) return <EmptyState headingLevel={1} title={id} description={t("notFound")} />;
  return (
    <>
      <BackLink to=".." label={t("guidesTitle")} />
      <PageHeader
        title={pick(g.title, locale)}
        description={pick(g.summary, locale)}
        actions={
          <Link to={g.where.path} className={linkButtonClass("primary")}>
            {t("openIn", { place: pick(g.where.label, locale) })}
            <ArrowRight aria-hidden className="size-4" />
          </Link>
        }
      />
      <div className="grid gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Card className="p-5">
          <h2 className="mb-4 text-sm font-semibold text-fg-muted">{t("stepsTitle")}</h2>
          <ol className="relative space-y-5 ps-10 before:absolute before:bottom-2 before:start-[0.9rem] before:top-2 before:w-px before:bg-line">
            {g.steps.map((s, i) => (
              <li key={i} className="relative">
                <span aria-hidden className="absolute -start-10 top-0 flex size-7 items-center justify-center rounded-full bg-accent-soft text-xs font-bold text-accent ring-4 ring-surface">
                  {i + 1}
                </span>
                <p className="pt-0.5 text-sm leading-relaxed text-fg">{pick(s, locale)}</p>
              </li>
            ))}
          </ol>
        </Card>
        {g.tips && g.tips.length > 0 && (
          <Card className="h-fit p-5">
            <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold text-fg-muted">
              <Lightbulb aria-hidden className="size-4 text-warn" />
              {t("tipsTitle")}
            </h2>
            <ul className="space-y-2.5 text-sm text-fg">
              {g.tips.map((tip, i) => (
                <li key={i}>{pick(tip, locale)}</li>
              ))}
            </ul>
          </Card>
        )}
      </div>
    </>
  );
}
