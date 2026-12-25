import { AlertTriangle, CheckCircle2, XCircle } from "lucide-react";
import { CopyButton } from "@openkaldera/ui";
import { aftnOffending, type Problem } from "../model/vona";
import { useAT } from "../text";

/** The bulletin exactly as it will leave, the elements the service fills on issue, and what still needs fixing. */
export function Preview({ text, subject, problems, aftn, problemText, onJump }: { text: string; subject: string; problems: Problem[]; aftn: boolean; problemText: (p: Problem) => string; onJump: (field: string) => void }) {
  const t = useAT();
  const errors = problems.filter((p) => p.level === "error");
  const warnings = problems.filter((p) => p.level === "warning");
  const bad = aftn ? aftnOffending(text) : [];
  return (
    <section aria-labelledby="vona-preview-title" className="min-w-0 rounded-xl border border-line bg-surface shadow-card">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-3">
        <div className="min-w-0">
          <h2 id="vona-preview-title" className="type-subheading text-fg">
            {t("previewTitle")}
          </h2>
          <p className="truncate text-xs text-fg-muted">{t("previewSubject", { subject })}</p>
        </div>
        <CopyButton text={text} label={t("copyText")} />
      </header>
      <pre tabIndex={0} aria-label={t("previewTitle")} className="max-h-[28rem] overflow-auto whitespace-pre-wrap break-words bg-surface-2 px-4 py-3 font-mono text-sm leading-6 text-fg">{text}</pre>
      <p className="border-t border-line px-4 py-2 text-xs text-fg-muted">{t("previewAssigned")}</p>
      <div className="border-t border-line px-4 py-3">
        {errors.length === 0 && warnings.length === 0 && bad.length === 0 ? (
          <p className="flex items-center gap-2 text-sm text-ok">
            <CheckCircle2 aria-hidden className="size-4" />
            {t("checksPass")}
          </p>
        ) : (
          <ul className="flex flex-col gap-1.5 text-sm" aria-label={t("checksTitle")}>
            {[...errors, ...warnings].map((p, i) => (
              <li key={`${p.field}-${p.code}-${i}`} className="flex items-start gap-2">
                {p.level === "error" ? <XCircle aria-hidden className="mt-0.5 size-4 shrink-0 text-bad" /> : <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0 text-warn" />}
                <button type="button" onClick={() => onJump(p.field)} className="text-start text-fg hover:underline focus-visible:outline-2 focus-visible:outline-accent">
                  {problemText(p)}
                </button>
              </li>
            ))}
            {bad.length > 0 && (
              <li className="flex items-start gap-2">
                <AlertTriangle aria-hidden className="mt-0.5 size-4 shrink-0 text-warn" />
                <span className="text-fg">{t("aftnCharsList", { chars: bad.map((c) => (c === "\n" ? "↵" : c)).join(" ") })}</span>
              </li>
            )}
          </ul>
        )}
      </div>
    </section>
  );
}
