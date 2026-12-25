import { ChevronRight, Info } from "lucide-react";
import { appText } from "@openkaldera/app-sdk";
import { useT } from "@openkaldera/i18n";
import type { RegisteredApp } from "../registry";
import { ShortcutTable } from "./ShortcutTable";
import { helpMessages } from "./messages";
import { Section } from "./Section";

/** The open app's own help (AppDefinition.help): summary, topics as disclosures, and the app's shortcuts. */
export function AppHelpSection({ app }: { app: RegisteredApp | undefined }) {
  const t = useT(helpMessages);
  const def = app?.kind === "builtin" ? app.def : undefined;
  const help = def?.help;
  const text = (k: string) => (def ? appText(def, k) : k);
  return (
    <Section icon={Info} title={app ? `${t("thisPage")}: ${app.summary.name}` : t("thisPage")}>
      {help?.summary ? <p className="text-sm text-fg">{text(help.summary)}</p> : <p className="text-sm text-fg-muted">{t("noAppHelp")}</p>}
      {help?.topics && help.topics.length > 0 && (
        <div className="mt-3 space-y-1.5">
          {help.topics.map((tp, i) => (
            <details key={i} className="group rounded-lg border border-line">
              <summary
                {...(i === 0 ? { "data-autofocus": true } : {})}
                className="flex cursor-pointer list-none items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-accent"
              >
                <ChevronRight aria-hidden className="size-4 shrink-0 text-fg-muted transition-transform group-open:rotate-90" />
                {text(tp.title)}
              </summary>
              <p className="px-3 pb-3 ps-9 text-sm text-fg-muted">{text(tp.body)}</p>
            </details>
          ))}
        </div>
      )}
      {app && help?.shortcuts && help.shortcuts.length > 0 && (
        <>
          <h4 className="mb-1.5 mt-4 text-xs font-bold uppercase tracking-wide text-fg-muted">{t("appShortcuts", { app: app.summary.name })}</h4>
          <ShortcutTable rows={help.shortcuts} label={text} />
        </>
      )}
    </Section>
  );
}
