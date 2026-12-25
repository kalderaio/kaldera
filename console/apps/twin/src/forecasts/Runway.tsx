import { formatDateTime } from "@openkaldera/app-sdk";
import type { Prediction } from "../api/schemas";
import { useTT } from "../shared/condition";
import { predictionTitle } from "./PredictionCard";

const DAY = 86_400_000;

/**
 * The weeks ahead as a runway: each prediction a bar from its act-by date to the crossing, so the work that must
 * start first is on top and the gap left to act is visible.
 */
export function Runway({ predictions, whereOf, days = 45, onPick }: { predictions: Prediction[]; whereOf: (p: Prediction) => string; days?: number; onPick?: (p: Prediction) => void }) {
  const t = useTT();
  const now = Date.now();
  const end = now + days * DAY;
  const pct = (ts: number) => `${(Math.max(0, Math.min(1, (ts - now) / (end - now))) * 100).toFixed(2)}%`;
  const weeks = Array.from({ length: Math.floor(days / 7) + 1 }, (_, i) => now + i * 7 * DAY);
  return (
    <div className="min-w-0">
      <div className="relative ms-[min(40%,12rem)] h-5 text-xs text-fg-muted" aria-hidden>
        {weeks.map((w, i) => (
          <span key={w} className="absolute -translate-x-1/2 whitespace-nowrap" style={{ left: pct(w) }}>
            {i === 0 ? t("fcNow") : formatDateTime(w, { day: "numeric", month: "short" })}
          </span>
        ))}
      </div>
      <ul className="flex flex-col gap-1.5">
        {predictions.map((p) => {
          const due = Date.parse(p.due);
          const cross = Date.parse(p.crosses_at);
          const color = p.severity === "fault" ? "var(--c-bad)" : "var(--c-warn)";
          const text = t("runwayRow", { title: predictionTitle(t, p, whereOf(p)), due: formatDateTime(p.due, { dateStyle: "medium" }), crosses: formatDateTime(p.crosses_at, { dateStyle: "medium" }) });
          return (
            <li key={p.id} className="flex items-center gap-2">
              <button type="button" onClick={() => onPick?.(p)} aria-label={text} className="w-[min(40%,12rem)] shrink-0 truncate text-start text-xs font-medium text-fg hover:underline focus-visible:outline-2 focus-visible:outline-accent">
                {whereOf(p)} · {t(p.kind === "battery" ? "kindBatteryShort" : p.kind === "mass_recentre" ? "kindMassShort" : p.kind === "storage" ? "kindStorageShort" : "kindLinkShort")}
              </button>
              <div aria-hidden className="relative h-5 min-w-0 flex-1 rounded bg-surface-2">
                {weeks.map((w) => <span key={w} className="absolute inset-y-0 w-px bg-line" style={{ left: pct(w) }} />)}
                <span className="absolute inset-y-1 rounded-sm" style={{ left: pct(due), width: `calc(${pct(cross)} - ${pct(due)})`, background: color, opacity: p.state === "open" ? 0.35 : 0.15 }} />
                <span className="absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 rotate-45 border-2" style={{ left: pct(cross), borderColor: color, background: p.state === "planned" ? color : "var(--c-surface)" }} />
              </div>
            </li>
          );
        })}
      </ul>
      <p className="mt-2 text-xs text-fg-muted">{t("runwayLegend")}</p>
    </div>
  );
}
