/**
 * The event form beside the seismogram. Amplitudes are a browser preview while picking, replaced by the magnitude
 * application's values.
 */
import { Link } from "react-router";
import clsx from "clsx";
import { Activity, AudioWaveform, PanelRightClose, Trash2, X } from "lucide-react";
import { formatNumber, useT } from "@kalderaio/app-sdk";
import { Badge, Button, IconButton, inputClass, PanelSection } from "@kalderaio/ui";
import type { FiBands, PhasePick } from "@kalderaio/wavecharts";
import { STATUSES, type CatalogEvent, type EventType, type Pick } from "../api";
import { pickerMessages } from "../messages";
import { Magnitudes } from "../events/Magnitudes";
import { SuggestionCard } from "./SuggestionCard";
import { TypeSelect } from "./TypeSelect";
import { formatDuration, formatEnergy, formatMagnitude, localTime } from "../shared/util";
import type { FiRow } from "./useDraft";

const DEFAULT_MAGNITUDE_TYPE = "ML";

export type Draft = {
  id: string | null;
  version: number | null;
  server: CatalogEvent | null;
  start: number;
  end: number;
  type: string;
  status: string;
  certainty: string;
  note: string;
  /** Empty: the earliest P pick's stream (or the first track) when saving. */
  firstStation: string;
  picks: PhasePick[];
  /** Stored picks taken in from the unassociated ones, sent back with their ids. */
  pulled?: Pick[];
};

/** Without the right to write, or a reviewed or final event without the right to review. */
export function draftReadOnly(draft: Draft, rights: { write: boolean; review: boolean }): boolean {
  const s = draft.server;
  const locked = !!s && (s.evaluation_status === "reviewed" || s.evaluation_status === "final") && !rights.review;
  return !rights.write || locked;
}

export type PreviewRow = { sid: string; label: string; value: number; unit: string } | { sid: string; label: string; value: null; unit: "" };

export function EventPanel({
  draft,
  types,
  timeZone,
  tracks,
  preview,
  rights,
  saving,
  error,
  savedAt,
  onChange,
  onRemovePick,
  onSave,
  onDelete,
  onClear,
  onAcceptSuggestion,
  magnitudeOrder,
  fi,
  onAnalyse,
  docked = false,
  onCollapse,
}: {
  /** The frequency index per track of the event window, and the volcano's bands (null when not set). */
  fi?: { rows: FiRow[]; bands: FiBands | null };
  /** Opens the analysis workbench on this event. */
  onAnalyse?: () => void;
  /** Docked beside the seismogram (no card frame, with a collapse button) rather than a card of its own. */
  docked?: boolean;
  onCollapse?: () => void;
  draft: Draft | null;
  types: EventType[];
  timeZone: string;
  tracks: { sid: string; label: string }[];
  preview: PreviewRow[];
  rights: { write: boolean; review: boolean };
  saving: boolean;
  error: string | null;
  savedAt: number | null;
  onChange: (patch: Partial<Draft>) => void;
  onRemovePick: (id: string) => void;
  onSave: () => void;
  onDelete: () => void;
  onClear: () => void;
  onAcceptSuggestion: () => void;
  magnitudeOrder?: string[];
}) {
  const t = useT(pickerMessages);
  const labelOf = (sid: string) => tracks.find((x) => x.sid === sid)?.label ?? sid.replace(/^FDSN:/, "").replace(/_/g, ".");

  if (!draft) {
    return (
      <section aria-labelledby="ev-panel" className="flex h-full flex-col rounded-xl border border-dashed border-line bg-surface p-5">
        <h2 id="ev-panel" className="type-subheading text-fg">{t("newEvent")}</h2>
        <div className="flex flex-1 flex-col items-center justify-center gap-3 py-8 text-center">
          <Activity aria-hidden className="size-8 text-fg-subtle" />
          <p className="text-sm font-medium text-fg">{t("noPickYet")}</p>
          <p className="max-w-xs text-sm text-fg-muted">{t("noPickYetBody")}</p>
        </div>
      </section>
    );
  }

  const s = draft.server;
  const locked = !!s && (s.evaluation_status === "reviewed" || s.evaluation_status === "final") && !rights.review;
  const readOnly = draftReadOnly(draft, rights);
  const statuses = STATUSES.filter((x) => rights.review || (x !== "reviewed" && x !== "final") || x === draft.status);
  const autoAmps = s ? s.amplitudes.filter((a) => a.evaluation_mode !== "manual") : [];
  const measured = s && s.measured_at && autoAmps.length > 0;
  const dur = (draft.end - draft.start) / 1000;
  const sortedPicks = [...draft.picks].sort((a, b) => a.time - b.time);
  const firstAuto = sortedPicks.find((p) => p.phase === "P")?.sid ?? tracks[0]?.sid ?? "";

  return (
    <section
      aria-labelledby="ev-panel"
      className={clsx("flex h-full min-h-0 w-full flex-col overflow-hidden bg-surface", !docked && "rounded-xl border border-line shadow-card")}
    >
      <header className="flex min-h-[var(--d-header)] items-center justify-between gap-2 border-b border-line ps-[var(--d-pad)] pe-0.5">
        <div className="min-w-0">
          <h2 id="ev-panel" className="text-sm font-semibold text-fg">{draft.id ? t("editEvent") : t("newEvent")}</h2>
          {s && (
            <p className="truncate text-xs text-fg-muted">
              {t("version", { n: s.version })} · {t("by", { author: s.author })} · {s.evaluation_mode === "automatic" ? t("automatic") : t("manual")}
            </p>
          )}
        </div>
        <div className="flex shrink-0 items-center">
          {docked && onCollapse && (
            <IconButton label={t("collapseForm")} icon={PanelRightClose} aria-expanded aria-controls="event-drawer" onClick={onCollapse} />
          )}
          <IconButton label={t("clearPick")} shortcut="Esc" icon={X} onClick={onClear} />
        </div>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="flex flex-col gap-[var(--d-gap)] border-b border-line p-[var(--d-pad)]">
          {locked && <p className="rounded-md bg-warn-soft px-2 py-1 text-xs text-warn">{t("readOnlyReviewed", { status: t(`status.${s!.evaluation_status}` as "status.final") })}</p>}

          <div className="grid grid-cols-2 gap-[var(--d-gap-s)]">
            <div>
              <div className="type-eyebrow">{t("start")}</div>
              <div className="font-mono text-sm tabular-nums text-fg">{localTime(draft.start, timeZone, true).slice(11)}</div>
              <div className="text-xs text-fg-muted">{localTime(draft.start, timeZone).slice(0, 10)}</div>
            </div>
            <div>
              <div className="type-eyebrow">{t("durationS")}</div>
              <div className="text-sm font-semibold tabular-nums text-fg">{formatDuration(dur)}</div>
            </div>
          </div>

          <div>
            <span className="type-eyebrow mb-0.5 block">{t("eventType")}</span>
            <TypeSelect types={types} value={draft.type} onChange={(code) => onChange({ type: code })} disabled={readOnly} label={t("eventType")} />
            <SuggestionCard type={draft.type} savedType={s?.type} classification={s?.classification ?? null} types={types} disabledReason={readOnly ? t("suggestionAcceptReadOnly") : undefined} onAccept={onAcceptSuggestion} />
          </div>

          <div className="grid grid-cols-2 gap-[var(--d-gap-s)]">
            <label className="text-sm">
              <span className="type-eyebrow mb-0.5 block">{t("status")}</span>
              <select className={inputClass} disabled={readOnly} value={draft.status} onChange={(e) => onChange({ status: e.target.value })}>
                {statuses.map((x) => (
                  <option key={x} value={x}>{t(`status.${x}` as "status.final")}</option>
                ))}
              </select>
            </label>
            <label className="text-sm">
              <span className="type-eyebrow mb-0.5 block">{t("certainty")}</span>
              <select className={inputClass} disabled={readOnly} value={draft.certainty} onChange={(e) => onChange({ certainty: e.target.value })}>
                <option value="known">{t("certaintyKnown")}</option>
                <option value="suspected">{t("certaintySuspected")}</option>
              </select>
            </label>
          </div>

          <label className="block text-sm">
            <span className="type-eyebrow mb-0.5 block">{t("firstStation")}</span>
            <select className={inputClass} disabled={readOnly} value={draft.firstStation || firstAuto} onChange={(e) => onChange({ firstStation: e.target.value })}>
              {[...new Set([firstAuto, ...tracks.map((x) => x.sid), draft.firstStation].filter(Boolean))].map((sid) => (
                <option key={sid} value={sid}>{labelOf(sid)}</option>
              ))}
            </select>
          </label>

          <label className="block text-sm">
            <span className="type-eyebrow mb-0.5 block">{t("note")}</span>
            <textarea
              className={clsx(inputClass, "h-14 py-1")}
              disabled={readOnly}
              value={draft.note}
              placeholder={t("notePlaceholder")}
              onChange={(e) => onChange({ note: e.target.value })}
            />
          </label>
        </div>

        <PanelSection title={t("phases")} summary={t("secPicks", { count: sortedPicks.length })} storageKey="picker.event.phases">
          {sortedPicks.length === 0 ? (
            <p className="text-xs text-fg-muted">{t("noPhases")}</p>
          ) : (
            <ul className="flex flex-col">
              {sortedPicks.map((p) => (
                <li key={p.id} className="flex h-6 items-center gap-1.5 text-xs leading-none">
                  <span className={clsx("inline-flex size-5 items-center justify-center rounded font-bold text-white", p.phase === "P" ? "bg-accent" : "bg-warn")}>{p.phase}</span>
                  <span className="min-w-0 flex-1 truncate text-fg">{labelOf(p.sid)}</span>
                  <span className="font-mono tabular-nums text-fg-muted">{localTime(p.time, timeZone, true).slice(11)}</span>
                  {!readOnly && <IconButton size="xs" label={t("removePhase", { phase: p.phase, station: labelOf(p.sid) })} icon={X} onClick={() => onRemovePick(p.id)} />}
                </li>
              ))}
            </ul>
          )}
        </PanelSection>

        <PanelSection
          title={t("amplitudes")}
          summary={measured ? `${s!.magnitude_type || DEFAULT_MAGNITUDE_TYPE} ${formatMagnitude(s!.magnitude)}` : t("amplitudePreview")}
          storageKey="picker.event.amplitudes"
          actions={
            measured ? (
              <Badge tone="ok">{t("amplitudeMeasured", { method: autoAmps[0]!.method || "–" })}</Badge>
            ) : (
              <span title={t("amplitudePreviewHint")}>
                <Badge tone="neutral">{t("amplitudePreview")}</Badge>
              </span>
            )
          }
        >
          {measured && (
            <div className="mb-1 grid grid-cols-2 gap-[var(--d-gap-s)]">
              <Figure label={t("magnitude")} value={`${s!.magnitude_type || DEFAULT_MAGNITUDE_TYPE} ${formatMagnitude(s!.magnitude)}`} />
              <Figure label={t("energy")} value={formatEnergy(s!.energy_j)} />
            </div>
          )}
          {s && <Magnitudes event={s} order={magnitudeOrder} className="mb-1" />}
          <AmplitudeBars
            rows={measured ? autoAmps.map((a) => ({ sid: a.sid, label: labelOf(a.sid), value: a.value, unit: a.unit })) : preview}
            muted={!measured}
          />
          {!measured && s && <p className="mt-1 text-xs text-fg-muted">{t("amplitudePending")}</p>}
          {!measured && !s && <p className="mt-1 text-xs text-fg-muted">{t("amplitudePreviewHint")}</p>}
        </PanelSection>

        {fi && <FrequencyIndex rows={fi.rows} bands={fi.bands} onAnalyse={onAnalyse} />}
      </div>

      <footer className="flex flex-wrap items-center gap-[var(--d-gap-s)] border-t border-line px-[var(--d-pad)] py-1.5">
        {error && <p role="alert" className="w-full text-xs text-bad">{t("errorSave")}: {error}</p>}
        <Button variant="primary" size="sm" loading={saving} disabled={readOnly || saving} onClick={onSave}>
          {draft.id ? t("saveChanges") : t("save")}
        </Button>
        {draft.id && rights.write && !locked && <IconButton variant="danger" label={t("deleteEvent")} icon={Trash2} onClick={onDelete} />}
        {savedAt && !saving && <span role="status" className="text-xs text-ok">{t("saved")}</span>}
        {draft.id && (
          <Link to={`../events/${draft.id}`} relative="path" className="ms-auto text-xs font-medium text-link hover:underline">
            {t("openDetail")}
          </Link>
        )}
      </footer>
    </section>
  );
}

function Figure({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md bg-surface-2 px-2 py-1">
      <div className="type-eyebrow">{label}</div>
      <div className="text-sm font-semibold tabular-nums text-fg">{value}</div>
    </div>
  );
}

/** Amplitudes per stream as bars on one scale, so the station nearest the source stands out at a glance. */
function AmplitudeBars({ rows, muted }: { rows: PreviewRow[]; muted: boolean }) {
  const top = Math.max(1e-12, ...rows.map((r) => (r.value === null ? 0 : r.value)));
  if (rows.length === 0) return null;
  return (
    <ul className="flex flex-col text-xs">
      {rows.map((r) => (
        <li key={r.sid} className="grid h-6 grid-cols-[minmax(0,6.5rem)_minmax(0,1fr)_5.5rem] items-center gap-2">
          <span className="truncate text-fg" title={r.label}>{r.label}</span>
          <span aria-hidden className="h-2 rounded-sm bg-surface-2">
            {r.value !== null && <span className={clsx("block h-2 rounded-sm", muted ? "bg-accent/45" : "bg-accent")} style={{ width: `${Math.max(2, (100 * r.value) / top)}%` }} />}
          </span>
          <span className="text-end font-mono tabular-nums text-fg-muted">
            {r.value === null ? "–" : `${formatNumber(r.value, { maximumSignificantDigits: 3 })} ${r.unit}`}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** FI per stream as bars either side of zero (negative leans low-frequency), with the mean and the bands used. */
function FrequencyIndex({ rows, bands, onAnalyse }: { rows: FiRow[]; bands: FiBands | null; onAnalyse?: () => void }) {
  const t = useT(pickerMessages);
  const vals = rows.map((r) => r.fi).filter((v): v is number => v !== null);
  const mean = vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
  const top = Math.max(1, ...vals.map(Math.abs));
  const fmt = (v: number) => formatNumber(v, { maximumFractionDigits: 2, signDisplay: "exceptZero" });
  const hz = (v: number) => formatNumber(v, { maximumSignificantDigits: 3 });
  return (
    <PanelSection
      title={t("eventFi")}
      summary={mean !== null ? t("eventFiMean", { value: fmt(mean) }) : undefined}
      storageKey="picker.event.fi"
      defaultOpen={false}
      keepSummary
      actions={onAnalyse && <IconButton size="xs" label={t("eventFiAnalyse")} icon={AudioWaveform} onClick={onAnalyse} />}
    >
      {!bands ? (
        <p className="text-xs text-fg-muted">{t("eventFiUnset")}</p>
      ) : (
        <>
          <ul className="flex flex-col text-xs">
            {rows.map((r) => (
              <li key={r.sid} className="grid h-6 grid-cols-[minmax(0,6.5rem)_minmax(0,1fr)_3.5rem] items-center gap-2">
                <span className="truncate text-fg" title={r.label}>{r.label}</span>
                <span aria-hidden className="relative h-2 rounded-sm bg-surface-2">
                  <span className="absolute inset-y-[-2px] start-1/2 w-px bg-fg-subtle" />
                  {r.fi !== null && (
                    <span
                      className={clsx("absolute inset-y-0 rounded-sm", r.fi < 0 ? "bg-teal" : "bg-accent")}
                      style={r.fi < 0 ? { right: "50%", width: `${(50 * -r.fi) / top}%` } : { left: "50%", width: `${(50 * r.fi) / top}%` }}
                    />
                  )}
                </span>
                <span className="text-end font-mono tabular-nums text-fg-muted">{r.fi === null ? "–" : fmt(r.fi)}</span>
              </li>
            ))}
          </ul>
          <p className="mt-1 text-xs text-fg-muted">{t("eventFiBands", { lo1: hz(bands.lower[0]), lo2: hz(bands.lower[1]), hi1: hz(bands.upper[0]), hi2: hz(bands.upper[1]) })}</p>
        </>
      )}
    </PanelSection>
  );
}
