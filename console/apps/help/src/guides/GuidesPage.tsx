/** The guides, by area: one tile per task, with where it happens and how many steps it takes. */
import { Link } from "react-router";
import { ListOrdered, MapPin } from "lucide-react";
import { useLocale, useT } from "@openkaldera/app-sdk";
import { PageHeader } from "@openkaldera/ui";
import { GUIDES } from "../content/guides";
import { pick } from "../content/types";
import { helpMessages } from "../messages";
import { AREAS } from "./areas";

export function GuidesPage() {
  const t = useT(helpMessages);
  const locale = useLocale();
  return (
    <>
      <PageHeader title={t("guidesTitle")} description={t("guidesLead")} />
      <div className="space-y-6">
        {AREAS.map((a) => {
          const list = GUIDES.filter((g) => g.area === a.id);
          if (!list.length) return null;
          return (
            <section key={a.id} aria-labelledby={`area-${a.id}`}>
              <h2 id={`area-${a.id}`} className="mb-2 flex items-center gap-2 text-sm font-semibold text-fg-muted">
                <a.icon aria-hidden className="size-4" />
                {t(a.label)}
              </h2>
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                {list.map((g) => (
                  <Link key={g.id} to={g.id} className="group flex flex-col gap-1.5 rounded-xl border border-line bg-surface p-4 shadow-card hover:border-accent/50 focus-visible:outline-2 focus-visible:outline-accent">
                    <span className="text-sm font-semibold text-fg group-hover:text-accent">{pick(g.title, locale)}</span>
                    <span className="text-sm text-fg-muted">{pick(g.summary, locale)}</span>
                    <span className="mt-auto flex gap-3 pt-1 text-xs text-fg-subtle">
                      <span className="inline-flex items-center gap-1"><MapPin aria-hidden className="size-3.5" />{pick(g.where.label, locale)}</span>
                      <span className="inline-flex items-center gap-1"><ListOrdered aria-hidden className="size-3.5" />{g.steps.length}</span>
                    </span>
                  </Link>
                ))}
              </div>
            </section>
          );
        })}
      </div>
    </>
  );
}
