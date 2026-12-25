import { useRef, useState, type RefObject } from "react";
import { Link } from "react-router";
import { ChevronRight } from "lucide-react";
import { clsx } from "clsx";
import type { RingState, Rollout, RolloutStation } from "@openkaldera/sdk";
import { Badge, Drawer, KeyValuePairs, type Tone } from "@openkaldera/ui";
import { STATION_MARKS, currentRing, ringLabel, ringStations, rolloutSubject, stationMark } from "../model";
import { ProgramStatusPanel } from "../programs/parts";
import { fmt, useUpdatesT } from "../text";
import { MarkGlyph } from "../MarkGlyph";

export function MarkLegend() {
  const t = useUpdatesT();
  return (
    <ul aria-label={t("legendLabel")} className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-fg-muted">
      {STATION_MARKS.map((m) => (
        <li key={m} className="inline-flex items-center gap-1.5">
          <MarkGlyph mark={m} />
          {t(`mark_${m}`)}
        </li>
      ))}
    </ul>
  );
}

const RING_TONE: Record<RingState, Tone> = { pending: "neutral", updating: "info", soaking: "info", passed: "ok", failed: "bad" };

export function RingBadge({ state }: { state: RingState }) {
  const t = useUpdatesT();
  return <Badge tone={RING_TONE[state]}>{t(`ringState_${state}`)}</Badge>;
}

export function useRingName() {
  const t = useUpdatesT();
  return (ring: { name: string }) => {
    const l = ringLabel(ring);
    return l.key === "ringCanary" ? t("ringCanary") : l.key === "ringWave" ? t("ringWave", { n: l.n }) : l.text;
  };
}

/** The rollout as its rings, left to right, each with its stations as marks; a station opens its detail. */
export function RingBoard({ rollout }: { rollout: Rollout }) {
  const t = useUpdatesT();
  const ringName = useRingName();
  const [open, setOpen] = useState<RolloutStation | null>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const current = currentRing(rollout);
  const active = rollout.state === "running" || rollout.state === "paused" || rollout.state === "halted";
  return (
    <section aria-label={t("ringsLabel", { version: rolloutSubject(rollout) })} className="flex flex-col gap-3">
      <ol className="flex flex-col gap-2 md:flex-row md:items-stretch md:overflow-x-auto md:pb-1">
        {rollout.rings.map((ring, i) => {
          const stations = ringStations(rollout, i);
          const passed = stations.filter((s) => s.passed).length;
          const name = ringName(ring);
          return (
            <li key={`${ring.name}-${i}`} className="flex flex-col gap-2 md:min-w-[13rem] md:flex-1 md:flex-row md:items-stretch">
              {i > 0 && <ChevronRight aria-hidden className="hidden size-5 shrink-0 self-center text-fg-subtle md:block" />}
              <div
                className={clsx(
                  "flex min-w-0 flex-1 flex-col gap-3 rounded-xl border bg-surface p-4 shadow-card",
                  ring.state === "failed" ? "border-bad/50" : active && i === current ? "border-accent" : "border-line",
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <h2 className="type-heading text-fg">{name}</h2>
                  <RingBadge state={ring.state} />
                </div>
                <div>
                  <div aria-hidden className="h-1.5 overflow-hidden rounded-full bg-surface-2">
                    <div className="h-full rounded-full bg-ok" style={{ width: `${stations.length ? (100 * passed) / stations.length : 0}%` }} />
                  </div>
                  <p className="type-caption mt-1 text-fg-muted">
                    {stations.length ? t("ringCount", { passed, total: stations.length }) : t("ringEmpty")}
                    {ring.passed_at ? ` · ${t("ringPassedAt", { when: fmt.ago(ring.passed_at) })}` : ring.started_at ? ` · ${t("ringStarted", { when: fmt.ago(ring.started_at) })}` : ""}
                  </p>
                </div>
                {stations.length > 0 && (
                  <ul aria-label={t("ringStations", { ring: name })} className="flex max-h-72 flex-wrap content-start gap-1.5 overflow-y-auto p-0.5">
                    {stations.map((s) => {
                      const mark = stationMark(s, rollout.version);
                      return (
                        <li key={s.station_id}>
                          <button
                            type="button"
                            aria-label={t("stationButton", { station: s.station_id, state: t(`mark_${mark}`) })}
                            aria-pressed={open?.station_id === s.station_id}
                            onClick={(e) => {
                              opener.current = e.currentTarget;
                              setOpen(s);
                            }}
                            className={clsx(
                              "inline-flex items-center gap-1.5 rounded-md border px-2 py-1 font-mono text-xs text-fg hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-accent",
                              mark === "failed" ? "border-bad/50 bg-bad-soft" : "border-line",
                            )}
                          >
                            <MarkGlyph mark={mark} />
                            {s.station_id}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            </li>
          );
        })}
      </ol>
      <MarkLegend />
      {open && <StationDrawer station={rollout.stations.find((s) => s.station_id === open.station_id) ?? open} rollout={rollout} onClose={() => setOpen(null)} returnFocus={opener} />}
    </section>
  );
}

function StationDrawer({ station: s, rollout, onClose, returnFocus }: { station: RolloutStation; rollout: Rollout; onClose: () => void; returnFocus: RefObject<HTMLButtonElement | null> }) {
  const t = useUpdatesT();
  const ringName = useRingName();
  const mark = stationMark(s, rollout.version);
  const ring = rollout.rings[s.ring];
  const known = ["downloading", "trial", "confirmed", "rolled_back", "refused", "failed"] as const;
  const state = (known as readonly string[]).includes(s.update_state) ? t(`updateState_${s.update_state as (typeof known)[number]}`) : s.update_state || t("updateStateNone");
  const active = rollout.state === "running" || rollout.state === "paused" || rollout.state === "halted";
  return (
    <Drawer open title={s.station_id} onClose={onClose} returnFocus={returnFocus}>
      <div className="flex flex-col gap-5 p-5">
        <p className="inline-flex items-center gap-2 text-sm font-medium text-fg">
          <MarkGlyph mark={mark} size={14} />
          {t(`mark_${mark}`)}
        </p>
        <div className="flex items-center gap-3 font-mono text-lg text-fg">
          <span>{s.from_version || t("unknown")}</span>
          <ChevronRight aria-hidden className="size-5 text-fg-subtle" />
          <span className={s.version === rollout.version ? "text-ok" : undefined}>{s.version || t("unknown")}</span>
        </div>
        <KeyValuePairs
          columns={2}
          items={[
            { label: t("stationFrom"), value: s.from_version || t("unknown") },
            { label: t("stationVersion"), value: s.version || t("unknown") },
            { label: t("stationUpdate"), value: state },
            { label: t("stationRing"), value: ring ? ringName(ring) : t("unknown") },
            { label: t("stationOnline"), value: s.online ? t("yes") : t("no") },
            { label: t("stationHealthy"), value: s.healthy ? t("yes") : t("no") },
            { label: t("stationPlatform"), value: s.platform || t("unknown") },
          ]}
        />
        {rollout.program && <ProgramStatusPanel station={s.station_id} program={rollout.program} />}
        {s.detail && (
          <div>
            <h3 className="text-sm font-semibold text-fg-muted">{t("stationDetail")}</h3>
            <p className="mt-1 whitespace-pre-wrap break-words rounded-lg bg-surface-2 p-3 font-mono text-xs text-fg">{s.detail}</p>
          </div>
        )}
        {active && s.from_version && s.from_version !== rollout.version && <p className="type-caption text-fg-muted">{t("stationAbortNote", { version: s.from_version })}</p>}
        <Link to={`/stations/${encodeURIComponent(s.station_id)}`} className="text-sm text-link hover:underline">
          {t("stationOpen")}
        </Link>
      </div>
    </Drawer>
  );
}
