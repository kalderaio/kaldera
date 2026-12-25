/** The classifier's suggestion beside the type: what it suggests, how sure it is, and the measures that decided it. */
import { Check, Sparkles } from "lucide-react";
import { formatNumber, useLocale, useT } from "@openkaldera/app-sdk";
import { Badge, Button } from "@openkaldera/ui";
import { typeInfo, type Classification, type EventType } from "../api";
import { pickerMessages } from "../messages";
import { formatDuration } from "../shared/util";
import { allFeatures, keyFeatures, suggestionState, type Feature } from "./suggestion";

export const percent = (v: number) => formatNumber(v, { style: "percent", maximumFractionDigits: 0 });

export function SuggestionCard({ type, savedType, classification, types, disabledReason, onAccept }: { type: string; savedType?: string; classification: Classification | null; types: EventType[]; disabledReason?: string; onAccept?: () => void }) {
  const t = useT(pickerMessages);
  const locale = useLocale();
  const state = suggestionState(type, classification);
  if (state === "none" || !classification) return null;
  const c = classification;
  if (state === "matches") {
    const unsaved = savedType !== undefined && savedType !== type;
    return (
      <p role={unsaved ? "status" : undefined} className="mt-1.5 flex items-center gap-1.5 text-xs text-fg-muted">
        <Check aria-hidden className="size-3.5 text-ok" />
        {unsaved ? t("suggestionAccepted") : t("suggestionMatches", { pct: percent(c.confidence) })}
      </p>
    );
  }
  const info = typeInfo(types, c.suggested_type, locale);
  const key = keyFeatures(c.features);
  const all = allFeatures(c.features);
  const others = Object.entries(c.probabilities)
    .filter(([code]) => code !== c.suggested_type)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3);
  return (
    <section aria-label={t("suggestionTitle")} className="mt-1 rounded-md border border-accent/30 bg-accent-soft/40 p-2">
      <div className="flex items-center gap-2">
        <Sparkles aria-hidden className="size-4 shrink-0 text-accent" />
        <span className="type-eyebrow">{t("suggestionTitle")}</span>
        <span className="ms-auto">
          <Badge tone="neutral">{c.method === "model" ? `${t("suggestionByModel")}${c.model ? ` ${c.model}` : ""}` : t("suggestionByRules")}</Badge>
        </span>
      </div>
      <div className="mt-2 flex items-center gap-2">
        <span aria-hidden className="size-3 shrink-0 rounded-full" style={{ backgroundColor: info.color }} />
        <span className="font-semibold text-fg">{c.suggested_type}</span>
        <span className="min-w-0 flex-1 truncate text-sm text-fg-muted">{info.name}</span>
      </div>
      <div className="mt-1.5 flex items-center gap-2 text-xs text-fg-muted">
        <span aria-hidden className="h-1.5 w-20 overflow-hidden rounded-full bg-surface-2">
          <span className="block h-full rounded-full bg-accent" style={{ width: `${Math.round(Math.min(1, Math.max(0, c.confidence)) * 100)}%` }} />
        </span>
        <span className="tabular-nums">{t("suggestionConfidence", { pct: percent(c.confidence) })}</span>
        {c.signal_class && <span>· {t("suggestionSignalClass", { cls: c.signal_class })}</span>}
      </div>
      {others.length > 0 && (
        <p className="mt-1 text-xs text-fg-muted">
          {t("suggestionProbabilities")}: {others.map(([code, p]) => `${code} ${percent(p)}`).join(", ")}
        </p>
      )}
      {key.length > 0 && (
        <dl aria-label={t("suggestionWhy")} className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-xs">
          {key.map((f) => (
            <FeatureRow key={f.name} f={f} />
          ))}
        </dl>
      )}
      {all.length > key.length && (
        <details className="mt-1.5 text-xs">
          <summary className="cursor-pointer text-link">{t("suggestionAllFeatures", { count: all.length })}</summary>
          <dl className="mt-1 grid grid-cols-2 gap-x-3 gap-y-1">
            {all.map((f) => (
              <FeatureRow key={f.name} f={f} raw />
            ))}
          </dl>
        </details>
      )}
      {onAccept && (
        <div className="mt-2.5 flex items-center gap-2">
          <Button size="sm" variant="primary" onClick={onAccept} disabled={!!disabledReason} disabledReason={disabledReason} aria-keyshortcuts="A">
            {t("suggestionAccept")}
          </Button>
          <kbd aria-hidden className="rounded border border-line bg-surface px-1.5 font-mono text-xs text-fg-muted">{t("suggestionAcceptKey")}</kbd>
        </div>
      )}
    </section>
  );
}

function FeatureRow({ f, raw }: { f: Feature; raw?: boolean }) {
  const t = useT(pickerMessages);
  const label = f.kind ? t(`feat_${f.kind}` as "feat_fi") : f.name;
  return (
    <div className="flex min-w-0 flex-col">
      <dt className="break-words text-fg-muted" title={raw ? f.name : undefined}>{label}</dt>
      <dd className="font-medium tabular-nums text-fg">{featureText(f, t)}</dd>
    </div>
  );
}

function featureText(f: Feature, t: (key: "fiLow" | "fiHigh" | "featYes" | "featNo") => string): string {
  const n = (v: number, d = 2) => formatNumber(v, { maximumFractionDigits: d });
  switch (f.kind) {
    case "fi":
      return `${n(f.value)} · ${f.value < 0 ? t("fiLow") : t("fiHigh")}`;
    case "peak":
    case "centroid":
      return `${n(f.value, 1)} Hz`;
    case "duration":
      return formatDuration(f.value);
    case "rise":
      return `${n(f.value)} s`;
    case "kurtosis":
    case "decay":
      return n(f.value, 1);
    case "sPhase":
      return f.value ? t("featYes") : t("featNo");
    case "stations":
      return n(f.value, 0);
    default:
      return formatNumber(f.value, { maximumSignificantDigits: 4 });
  }
}
