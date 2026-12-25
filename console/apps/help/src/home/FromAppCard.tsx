/** Arriving from an app (?from=<id>): that app's own help first, its topics and shortcuts, and a way back. */
import { Link } from "react-router";
import { ArrowLeft, ChevronRight } from "lucide-react";
import type { ResolvedAppHelp } from "@openkaldera/app-sdk";
import { useT } from "@openkaldera/app-sdk";
import { ShortcutTable } from "@openkaldera/shell";
import { Card, CardHeader } from "@openkaldera/ui";
import { helpMessages } from "../messages";

export function FromAppCard({ help }: { help: ResolvedAppHelp }) {
  const t = useT(helpMessages);
  return (
    <Card className="mb-6">
      <CardHeader
        title={t("fromApp", { app: help.app.name })}
        description={help.summary ?? undefined}
        actions={
          <Link to={help.app.basePath} className="inline-flex items-center gap-1.5 text-sm font-medium text-link hover:underline">
            <ArrowLeft aria-hidden className="size-4" />
            {t("fromAppOpen", { app: help.app.name })}
          </Link>
        }
      />
      <div className="grid gap-4 p-4 lg:grid-cols-2">
        {help.topics.length > 0 && (
          <div className="space-y-1.5">
            {help.topics.map((tp, i) => (
              <details key={i} className="group rounded-lg border border-line" open={i === 0}>
                <summary className="flex cursor-pointer list-none items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium hover:bg-surface-2">
                  <ChevronRight aria-hidden className="size-4 shrink-0 text-fg-muted transition-transform group-open:rotate-90" />
                  {tp.title}
                </summary>
                <p className="px-3 pb-3 ps-9 text-sm text-fg-muted">{tp.body}</p>
              </details>
            ))}
          </div>
        )}
        {help.shortcuts.length > 0 && (
          <div>
            <h3 className="mb-2 text-xs font-semibold text-fg-muted">{t("fromAppShortcuts")}</h3>
            <ShortcutTable rows={help.shortcuts} label={(k) => k} headingLevel={4} />
          </div>
        )}
      </div>
    </Card>
  );
}
