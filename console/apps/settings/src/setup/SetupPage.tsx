/** First installation, step by step. It can be left and continued: each step is done when what it makes exists. */
import { useState, type ReactNode } from "react";
import { Link } from "react-router";
import clsx from "clsx";
import { Check, ChevronDown } from "lucide-react";
import { useT } from "@openkaldera/app-sdk";
import { Alert, EmptyState, ErrorState, Loading, PageHeader } from "@openkaldera/ui";
import { settingsMessages } from "../messages";
import { DataStep } from "./DataStep";
import { ObservatoryStep } from "./ObservatoryStep";
import { SourceStep } from "./SourceStep";
import { StationStep } from "./StationStep";
import { VolcanoStep } from "./VolcanoStep";
import { STEPS, type Step } from "./model";
import { useSetup } from "./useSetup";

const NEEDS: Record<Step, Step | null> = { observatory: null, volcano: null, station: "volcano", source: "station", data: "source" };

export function SetupPage() {
  const t = useT(settingsMessages);
  const s = useSetup();
  const [code, setCode] = useState<string | null>(null);
  const [picked, setPicked] = useState<Step | "none" | null>(null);
  const header = <PageHeader title={t("setupTitle")} description={t("setupDescription")} />;

  if (s.pending) return <Loading label={t("loading")} />;
  if (s.error) return <>{header}<ErrorState error={s.error} onRetry={s.retry} /></>;
  if (!s.can) return <>{header}<EmptyState title={t("setupNotAllowed")} description={t("setupNotAllowedBody")} /></>;

  const next = STEPS.find((k) => !s.done[k]) ?? null;
  const open = picked ?? next;
  const finished = STEPS.filter((k) => s.done[k]).length;
  const summary: Record<Step, string> = {
    observatory: s.settings?.settings.observatory.name ?? "",
    volcano: s.volcano?.display_name ?? "",
    station: s.stations.map((x) => `${x.network}.${x.code}`).join(", "),
    source: t("setupArriving", { count: s.stations.filter((x) => x.arrived).length, total: s.stations.length }),
    data: s.done.data ? t("setupWatching") : "",
  };
  const station = s.stations.find((x) => x.code === code) ?? s.stations.find((x) => !x.arrived) ?? s.stations[0];
  const advance = () => setPicked(null);
  const connect = (added: string) => {
    setCode(added);
    setPicked("source");
  };
  const body: Record<Step, () => ReactNode> = {
    observatory: () => <ObservatoryStep onDone={advance} />,
    volcano: () => <VolcanoStep setup={s} onDone={advance} />,
    station: () => <StationStep setup={s} onDone={connect} />,
    source: () => station && <SourceStep key={station.code} setup={s} station={station} onStation={setCode} />,
    data: () => station && <DataStep setup={s} station={s.stations.find((x) => x.arrived) ?? station} onDone={advance} />,
  };

  return (
    <>
      {header}
      <p role="status" className="mb-3 text-sm text-fg-muted">
        {t("setupProgress", { done: finished, total: STEPS.length })}
      </p>
      {next === null && <Alert type="success" header={t("setupComplete")}><Next /></Alert>}
      <ol className="mt-4 flex flex-col gap-3">
        {STEPS.map((k, i) => {
          const done = s.done[k];
          const need = NEEDS[k];
          const blocked = !done && need !== null && !s.done[need];
          const shown = open === k && !blocked;
          return (
            <li key={k} className="rounded-xl border border-line bg-surface shadow-card">
              <h2>
                <button
                  type="button"
                  aria-expanded={shown}
                  aria-controls={shown ? `setup-${k}` : undefined}
                  disabled={blocked}
                  onClick={() => setPicked(shown ? "none" : k)}
                  className="flex w-full items-center gap-3 rounded-xl px-4 py-3 text-start focus-visible:outline-2 focus-visible:outline-accent disabled:cursor-not-allowed"
                >
                  <span aria-hidden className={clsx("grid size-7 shrink-0 place-items-center rounded-full border text-sm font-semibold", done ? "border-ok bg-ok-soft text-ok" : shown ? "border-accent text-accent" : "border-line text-fg-muted")}>
                    {done ? <Check className="size-4" /> : i + 1}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className={clsx("type-subheading block", blocked ? "text-fg-muted" : "text-fg")}>{t(`setupStep_${k}`)}</span>
                    <span className="block truncate text-xs text-fg-muted">
                      {done ? `${t("setupDone")}${summary[k] ? ` · ${summary[k]}` : ""}` : blocked ? t("setupBlocked", { step: t(`setupStep_${need}`) }) : t(`setupHint_${k}`)}
                    </span>
                  </span>
                  {!blocked && <ChevronDown aria-hidden className={clsx("size-4 shrink-0 text-fg-muted transition-transform", shown && "rotate-180")} />}
                </button>
              </h2>
              {shown && (
                <div id={`setup-${k}`} className="border-t border-line p-4">
                  {body[k]()}
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </>
  );
}

function Next() {
  const t = useT(settingsMessages);
  const links = [
    ["/access", "setupNextPeople"],
    ["/settings/alert-routing", "setupNextAlerts"],
    ["/settings/volcanoes", "setupNextTuning"],
  ] as const;
  return (
    <ul className="mt-1 list-disc ps-5">
      {links.map(([to, key]) => (
        <li key={to}>
          <Link to={to} className="text-link hover:underline">{t(key)}</Link>
        </li>
      ))}
    </ul>
  );
}
