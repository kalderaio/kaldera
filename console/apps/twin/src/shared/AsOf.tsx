import { useEffect, useId, useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import { clsx } from "clsx";
import { ChevronLeft, ChevronRight, Pause, Play, Radio } from "lucide-react";
import { formatDateTime } from "@openkaldera/app-sdk";
import { Button, IconButton, Select } from "@openkaldera/ui";
import type { Timeline } from "../api/schemas";
import { stepIndex } from "../model/asof";
import { useTT } from "./condition";

export const RANGES = [7, 30] as const;

/** The time the page shows, in the address: ?at= for a past time (absent is live) and ?range= for the replay window. */
export function useAsOf() {
  const [params, setParams] = useSearchParams();
  const at = params.get("at");
  const days = Number(params.get("range")) === 30 ? 30 : 7;
  const set = (key: string, v: string | null) =>
    setParams(
      (p) => {
        const next = new URLSearchParams(p);
        if (v === null) next.delete(key);
        else next.set(key, v);
        return next;
      },
      { replace: true },
    );
  return { at: at && !Number.isNaN(Date.parse(at)) ? at : null, setAt: (v: string | null) => set("at", v), days, setDays: (d: number) => set("range", d === 7 ? null : String(d)) };
}

/** Keeps ?at and ?range when moving between the app's pages. */
export function useAsOfQuery(): string {
  const [params] = useSearchParams();
  const keep = new URLSearchParams();
  for (const k of ["at", "range"]) if (params.get(k)) keep.set(k, params.get(k)!);
  return keep.size ? `?${keep}` : "";
}

/**
 * Replay control: a strip of the network's condition over the window (share of stations down and degraded per
 * step), a slider over it, step and play buttons, and the way back to live.
 */
export function TimeSlider({ timeline, ids, at, onAt, days, onDays, compact }: { timeline: Timeline | undefined; ids: string[]; at: string | null; onAt: (v: string | null) => void; days: number; onDays: (d: number) => void; compact?: boolean }) {
  const t = useTT();
  const sliderId = useId();
  const [playing, setPlaying] = useState(false);
  const times = timeline?.times ?? [];
  const last = times.length - 1;
  const index = at && timeline ? stepIndex(timeline, Date.parse(at)) : last;

  const bars = useMemo(() => {
    if (!timeline) return [];
    return times.map((_, i) => {
      let down = 0;
      let degraded = 0;
      for (const id of ids) {
        const c = timeline.nodes[id]?.[i];
        if (c === "x") down++;
        else if (c === "d") degraded++;
      }
      return { down: down / Math.max(1, ids.length), degraded: degraded / Math.max(1, ids.length) };
    });
  }, [timeline, ids.join(",")]); // eslint-disable-line react-hooks/exhaustive-deps

  const go = (i: number) => {
    if (i >= last) onAt(null);
    else onAt(times[Math.max(0, i)]!);
  };

  useEffect(() => {
    if (!playing) return;
    if (index >= last) {
      setPlaying(false);
      return;
    }
    const h = setTimeout(() => go(index + 1), 450);
    return () => clearTimeout(h);
  }, [playing, index, last]); // eslint-disable-line react-hooks/exhaustive-deps

  const live = at === null;
  const shown = live ? t("asOfLive") : formatDateTime(at, { dateStyle: "medium", timeStyle: "short" });
  return (
    <div role="group" aria-label={t("asOfControls")} className={clsx("flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-2", compact && "text-sm")}>
      <div className="flex items-center gap-1">
        <IconButton variant="ghost" size="sm" icon={ChevronLeft} label={t("asOfBack")} disabled={!timeline || index <= 0} onClick={() => go(index - 1)} />
        <IconButton variant="ghost" size="sm" icon={playing ? Pause : Play} label={playing ? t("asOfPause") : t("asOfPlay")} disabled={!timeline || (live && !playing && last <= 0)} onClick={() => {
          if (!playing && live) onAt(times[0] ?? null);
          setPlaying(!playing);
        }} />
        <IconButton variant="ghost" size="sm" icon={ChevronRight} label={t("asOfForward")} disabled={!timeline || live} onClick={() => go(index + 1)} />
      </div>
      <div className="relative min-w-[12rem] flex-1">
        <svg aria-hidden viewBox={`0 0 ${Math.max(1, bars.length)} 20`} preserveAspectRatio="none" className="block h-5 w-full rounded-sm bg-surface-2">
          {bars.map((b, i) => (
            <g key={i}>
              <rect x={i} y={20 - b.down * 20} width={1.02} height={b.down * 20} fill="var(--c-bad)" />
              <rect x={i} y={20 - (b.down + b.degraded) * 20} width={1.02} height={b.degraded * 20} fill="var(--c-warn)" opacity={0.85} />
            </g>
          ))}
          {bars.length > 0 && <rect x={index} y={0} width={Math.max(0.6, bars.length / 300)} height={20} fill="var(--c-accent)" />}
        </svg>
        <label htmlFor={sliderId} className="sr-only">{t("asOfSlider")}</label>
        <input
          id={sliderId}
          type="range"
          min={0}
          max={Math.max(0, last)}
          step={1}
          value={Math.max(0, index)}
          disabled={!timeline}
          aria-valuetext={index >= last ? t("asOfLive") : formatDateTime(times[index] ?? Date.now(), { dateStyle: "medium", timeStyle: "short" })}
          onChange={(e) => {
            setPlaying(false);
            go(Number(e.target.value));
          }}
          className="mt-1 block w-full accent-[var(--c-accent)]"
        />
      </div>
      <div className="flex items-center gap-2">
        <span aria-live="polite" className={clsx("inline-flex min-w-[9rem] items-center gap-1.5 whitespace-nowrap text-sm font-medium tabular-nums", live ? "text-ok" : "text-fg")}>
          {live && <Radio aria-hidden className="size-3.5" />}
          {shown}
        </span>
        {!live && (
          <Button size="sm" variant="secondary" onClick={() => { setPlaying(false); onAt(null); }}>
            {t("asOfGoLive")}
          </Button>
        )}
        <Select
          aria-label={t("asOfRange")}
          value={String(days)}
          onChange={(e) => { setPlaying(false); onAt(null); onDays(Number(e.target.value)); }}
          options={RANGES.map((d) => ({ value: String(d), label: t("rangeDays", { days: d }) }))}
        />
      </div>
    </div>
  );
}
