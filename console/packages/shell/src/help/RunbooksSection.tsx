import { BookOpen } from "lucide-react";
import { useT } from "@openkaldera/i18n";
import { helpMessages } from "./messages";
import type { Runbook } from "./runbooks";
import { Section } from "./Section";

/** The runbooks bundled with this build, each opening in the drawer; or where to find them if none are bundled. */
export function RunbooksSection({ runbooks, onOpen, autofocus }: { runbooks: Runbook[] | null; onOpen: (r: Runbook) => void; autofocus: boolean }) {
  const t = useT(helpMessages);
  return (
    <Section icon={BookOpen} title={t("runbooks")}>
      {runbooks && runbooks.length === 0 ? (
        <p className="text-sm text-fg-muted">{t("runbooksMissing")}</p>
      ) : (
        <>
          <p className="mb-2 text-sm text-fg-muted">{t("runbooksNote")}</p>
          <ul className="space-y-1">
            {(runbooks ?? []).map((r, i) => (
              <li key={r.id}>
                <button
                  type="button"
                  {...(i === 0 && autofocus ? { "data-autofocus": true } : {})}
                  onClick={() => onOpen(r)}
                  className="flex w-full items-start gap-2 rounded-lg px-2 py-2 text-start hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-accent"
                >
                  <BookOpen aria-hidden className="mt-0.5 size-4 shrink-0 text-accent" />
                  <span className="min-w-0">
                    <span className="block text-sm font-medium text-link">{r.title}</span>
                    {r.summary && <span className="block text-xs text-fg-muted">{r.summary}</span>}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </Section>
  );
}
