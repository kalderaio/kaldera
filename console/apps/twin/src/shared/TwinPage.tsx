import type { ReactNode } from "react";
import { PageHeader } from "@openkaldera/ui";
import { useTT } from "./condition";

/** Every page: the question in the header, then the answer. */
export function TwinPage({ title, description, actions, toolbar, breadcrumbs, children }: { title: string; description?: string; actions?: ReactNode; toolbar?: ReactNode; breadcrumbs?: ReactNode; children: ReactNode }) {
  const t = useTT();
  return (
    <>
      <PageHeader title={title} description={description} actions={actions} breadcrumbs={breadcrumbs} />
      {toolbar && (
        <div role="group" aria-label={t("viewControls")} className="mb-5 flex flex-wrap items-center gap-x-4 gap-y-3 rounded-xl border border-line bg-surface px-4 py-3">
          {toolbar}
        </div>
      )}
      {children}
    </>
  );
}
