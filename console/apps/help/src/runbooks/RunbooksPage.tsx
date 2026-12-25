/** The operations runbooks, as tiles. */
import { Link } from "react-router";
import { ClipboardList } from "lucide-react";
import { useT } from "@openkaldera/app-sdk";
import { EmptyState, Loading, PageHeader } from "@openkaldera/ui";
import { helpMessages } from "../messages";
import { useLibrary } from "../shared/useLibrary";

export function RunbooksPage() {
  const t = useT(helpMessages);
  const lib = useLibrary();
  const list = lib.data?.runbooks ?? [];
  return (
    <>
      <PageHeader title={t("runbooksTitle")} description={t("runbooksLead")} />
      {lib.isPending ? (
        <Loading label={t("loading")} />
      ) : list.length === 0 ? (
        <EmptyState headingLevel={2} title={t("runbooksTitle")} description={t("runbooksMissing")} icon={ClipboardList} />
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {list.map((r) => (
            <Link key={r.id} to={r.id} className="group flex gap-3 rounded-xl border border-line bg-surface p-4 shadow-card hover:border-accent/50 focus-visible:outline-2 focus-visible:outline-accent">
              <ClipboardList aria-hidden className="mt-0.5 size-5 shrink-0 text-accent" />
              <span className="min-w-0">
                <span className="block text-sm font-semibold text-fg group-hover:text-accent">{r.title}</span>
                <span className="mt-1 block text-sm text-fg-muted">{r.summary}</span>
              </span>
            </Link>
          ))}
        </div>
      )}
    </>
  );
}
