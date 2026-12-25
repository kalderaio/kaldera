/**
 * The workbench's signal tools: the processing row (mains notch, resampling), the detector's STA/LTA over the range
 * with its trigger lines, and a stack of several channels aligned on picks or correlation lags.
 */
import { useMemo, useState } from "react";
import { formatNumber, useT } from "@openkaldera/i18n";
import { Checkbox, fieldClassXs, Select } from "@openkaldera/ui";
import type { WaveClient } from "../client";
import { dataKey } from "../chart/seismogram/format";
import type { StackMethod } from "../dsp/stack";
import type { StaLtaTuning } from "../dsp/stalta";
import type { WorkbenchStack, WorkbenchStaLta } from "../engine/signal";
import { formatInstant } from "../time";
import { channelCode, stationOf } from "./components";
import { workbenchMessages } from "./messages";
import { formatHz } from "./units";
import { MAX_RANGE_MS, useLatest, useLoaded } from "./useWorkbench";

const RESAMPLE_RATES = [200, 100, 50, 40, 25, 20, 10];

export type NotchState = { on: boolean; hz: number; harmonics: boolean };

/** The notch and resampling, applied after the correction to the trace and every analysis. */
export function ProcessingRow({ notch, onNotch, mainsHz, resampleHz, onResample, rate }: { notch: NotchState; onNotch: (n: NotchState) => void; mainsHz: number | null; resampleHz: number | null; onResample: (hz: number | null) => void; rate: number }) {
  const t = useT(workbenchMessages);
  const valid = notch.hz > 0 && notch.hz < rate / 2;
  return (
    <fieldset className="m-0 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-line px-2 py-0.5 text-xs">
      <legend className="sr-only">{t("processing")}</legend>
      <Checkbox size="xs" checked={notch.on} onChange={(on) => onNotch({ ...notch, on })}>
        {t("notch")}
      </Checkbox>
      <label className="inline-flex items-center gap-1 text-fg-muted">
        <span className="sr-only">{t("notchHz")}</span>
        <input
          inputMode="decimal"
          aria-label={t("notchHz")}
          aria-invalid={!valid || undefined}
          value={String(notch.hz)}
          onChange={(e) => {
            const v = Number(e.target.value);
            if (Number.isFinite(v)) onNotch({ ...notch, hz: v });
          }}
          className={`${fieldClassXs} w-14`}
        />
        Hz
      </label>
      <Checkbox size="xs" checked={notch.harmonics} onChange={(harmonics) => onNotch({ ...notch, harmonics })}>
        {t("harmonics")}
      </Checkbox>
      <span className="text-fg-muted">{mainsHz ? t("mainsFromSettings", { hz: formatHz(mainsHz) }) : t("mainsUnset")}</span>
      <label className="ms-auto inline-flex items-center gap-1.5 text-fg-muted">
        {t("resample")}
        <select
          value={resampleHz ?? ""}
          onChange={(e) => onResample(e.target.value ? Number(e.target.value) : null)}
          className={fieldClassXs}
        >
          <option value="">{t("resampleOff", { hz: formatHz(rate) })}</option>
          {RESAMPLE_RATES.filter((r) => r < rate).map((r) => (
            <option key={r} value={r}>
              {t("resampleTo", { hz: formatHz(r) })}
            </option>
          ))}
        </select>
      </label>
    </fieldset>
  );
}

const M = { top: 6, right: 8, bottom: 20, left: 36 };

export function StaLtaView({ client, sid, label, t0, t1, tuning, fromSettings, width, height, timeZone }: { client: WaveClient; sid: string; label: string; t0: number; t1: number; tuning: StaLtaTuning; fromSettings: boolean; width: number; height: number; timeZone: string }) {
  const t = useT(workbenchMessages);
  const lead = Math.max(t1 - MAX_RANGE_MS, t0 - tuning.ltaS * 3000);
  const loaded = useLoaded(client, [sid], lead, t1);
  const iw = Math.max(40, width - M.left - M.right);
  const res = useLatest<WorkbenchStaLta>(loaded.status === "ready" ? () => client.staLta({ key: dataKey(sid), t0, t1, lead, tuning, width: iw }) : null, [loaded.version, sid, t0, t1, lead, JSON.stringify(tuning), iw]);
  const d = res.data?.status === "ok" ? res.data : null;
  const ih = height - M.top - M.bottom;
  const ymax = Math.max(tuning.triggerOn * 1.4, d?.peak ?? 0) * 1.05;
  const ty = (v: number) => M.top + ih - (Math.min(v, ymax) / ymax) * ih;
  const tx = (ms: number) => M.left + ((ms - t0) / (t1 - t0 || 1)) * iw;
  let path = "";
  if (d) {
    const n = d.max.length;
    let pen = false;
    for (let i = 0; i < n; i++) {
      const v = d.max[i]!;
      if (Number.isNaN(v)) {
        pen = false;
        continue;
      }
      path += `${pen ? "L" : "M"}${(M.left + ((i + 0.5) / n) * iw).toFixed(1)},${ty(v).toFixed(1)}`;
      pen = true;
    }
  }
  const time = (ms: number) => formatInstant(ms, timeZone, false).slice(11);
  const settings = t("staltaSettings", { lo: formatHz(tuning.band[0]), hi: formatHz(tuning.band[1]), sta: formatNumber(tuning.staS), lta: formatNumber(tuning.ltaS), on: formatNumber(tuning.triggerOn), off: formatNumber(tuning.triggerOff) });
  if (loaded.status === "error") return <p role="alert" className="text-bad">{t("loadError", { error: loaded.error ?? "" })}</p>;
  if (res.data?.status === "no-data") return <p className="text-fg-muted">{t("noData", { channel: label })}</p>;
  return (
    <div className="flex flex-col gap-2" aria-busy={!d || res.pending}>
      <p className="text-xs text-fg-muted">
        <span className="font-medium text-fg">{settings}</span> · {fromSettings ? t("staltaFromSettings") : t("staltaDefaults")}
      </p>
      <svg role="img" aria-label={t("staltaLabel", { channel: label, count: d?.triggers.length ?? 0, peak: formatNumber(d?.peak ?? 0, { maximumFractionDigits: 1 }) })} width={width} height={height} className="block max-w-full">
        {d && d.readyAt > t0 && <rect x={M.left} y={M.top} width={Math.max(0, Math.min(iw, tx(d.readyAt) - M.left))} height={ih} fill="var(--c-surface-2)" />}
        {d?.triggers.map((g, i) => {
          const a = Math.max(M.left, tx(g.on));
          const b = Math.min(M.left + iw, tx(g.off ?? t1));
          return <rect key={i} x={a} y={M.top} width={Math.max(1, b - a)} height={ih} fill="color-mix(in srgb, var(--c-warn) 16%, transparent)" />;
        })}
        {[0, tuning.triggerOff, tuning.triggerOn, ymax / 1.05].map((v, i) => (
          <text key={i} x={M.left - 4} y={ty(v) + 4} textAnchor="end" fontSize={12} fill="var(--c-fg-muted)">
            {formatNumber(v, { maximumFractionDigits: 1 })}
          </text>
        ))}
        <line x1={M.left} x2={M.left + iw} y1={ty(tuning.triggerOn)} y2={ty(tuning.triggerOn)} stroke="var(--c-bad)" strokeDasharray="4 3" />
        <line x1={M.left} x2={M.left + iw} y1={ty(tuning.triggerOff)} y2={ty(tuning.triggerOff)} stroke="var(--c-teal)" strokeDasharray="4 3" />
        <path d={path} fill="none" stroke="var(--c-accent)" strokeWidth={1.3} />
        {d?.triggers.map((g, i) => (
          <line key={i} x1={tx(g.on)} x2={tx(g.on)} y1={M.top} y2={M.top + ih} stroke="var(--c-bad)" strokeWidth={1.5} />
        ))}
        <line x1={M.left} x2={M.left + iw} y1={M.top + ih} y2={M.top + ih} stroke="var(--c-line)" />
        <text x={M.left} y={height - 4} fontSize={12} fill="var(--c-fg-muted)">
          {time(t0)}
        </text>
        <text x={M.left + iw} y={height - 4} textAnchor="end" fontSize={12} fill="var(--c-fg-muted)">
          {time(t1)}
        </text>
      </svg>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-muted">
        <Key color="var(--c-bad)" dashed label={t("triggerOn", { value: formatNumber(tuning.triggerOn) })} />
        <Key color="var(--c-teal)" dashed label={t("triggerOff", { value: formatNumber(tuning.triggerOff) })} />
        {d && d.readyAt > t0 && <span>{t("ltaFilling")}</span>}
      </div>
      {d && (
        <ul className="m-0 flex list-none flex-col gap-0.5 p-0 text-xs">
          {d.triggers.length === 0 && <li className="text-fg-muted">{t("noTriggers")}</li>}
          {d.triggers.map((g, i) => (
            <li key={i} className="flex justify-between gap-2 tabular-nums">
              <span className="text-fg">{t("triggerAt", { time: time(g.on) })}</span>
              <span className="text-fg-muted">{g.off === null ? t("stillOn") : t("triggerFor", { seconds: formatNumber((g.off - g.on) / 1000, { maximumFractionDigits: 1 }) })}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Key({ color, dashed, label }: { color: string; dashed?: boolean; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <svg aria-hidden width="14" height="4">
        <line x1="0" x2="14" y1="2" y2="2" stroke={color} strokeWidth={2} strokeDasharray={dashed ? "4 2" : undefined} />
      </svg>
      {label}
    </span>
  );
}

export type WorkbenchPick = { sid: string; phase: string; time: number };

type Align = "picks" | "cc";

const PRE_MS = 1000;
const POST_MS = 3000;

export function StackView({ client, channels, picks, fallback, t0, t1, band, width }: { client: WaveClient; channels: { sid: string; label: string }[]; picks: WorkbenchPick[]; fallback: number; t0: number; t1: number; band: [number, number]; width: number }) {
  const t = useT(workbenchMessages);
  const [phase, setPhase] = useState<"P" | "S">("P");
  const [align, setAlign] = useState<Align>("cc");
  const [method, setMethod] = useState<StackMethod>("pws");
  const anchorOf = (sid: string): number | null => picks.find((p) => p.phase === phase && (p.sid === sid || stationOf(p.sid) === stationOf(sid)))?.time ?? null;
  const picked = channels.filter((c) => anchorOf(c.sid) !== null);
  const [chosen, setChosen] = useState<string[] | null>(null);
  const selected = chosen ?? (picked.length >= 2 ? picked : channels).slice(0, 12).map((c) => c.sid);
  const sids = useMemo(() => channels.filter((c) => selected.includes(c.sid)).map((c) => c.sid), [channels, selected.join()]); // eslint-disable-line react-hooks/exhaustive-deps
  const loaded = useLoaded(client, sids, t0, t1);
  const items = sids.map((sid) => ({ key: dataKey(sid), anchor: anchorOf(sid) ?? fallback }));
  const itemsKey = items.map((i) => `${i.key}@${Math.round(i.anchor)}`).join(",");
  const res = useLatest<WorkbenchStack>(
    loaded.status === "ready" && items.length >= 2 ? () => client.stack({ items, band, options: { pre: PRE_MS, post: POST_MS, method, align: align === "cc" ? "cc" : "anchors", maxLagMs: 300 } }) : null,
    [loaded.version, itemsKey, method, align, band.join()],
    60,
  );
  const d = res.data?.status === "ok" ? res.data : null;
  const labelOf = (sid: string) => channels.find((c) => c.sid === sid)?.label ?? channelCode(sid);
  const plotW = Math.max(120, width - 140);
  const toggle = (sid: string, on: boolean) => setChosen(on ? [...selected, sid] : selected.filter((s) => s !== sid));
  return (
    <div className="flex flex-col gap-2" aria-busy={res.pending}>
      <div className="flex flex-wrap items-end gap-[var(--d-gap-s)] text-xs">
        <label className="flex min-w-[6rem] flex-col gap-[var(--d-label-gap)] font-medium text-fg-muted">
          {t("stackPhase")}
          <Select fieldSize="xs" value={phase} onChange={(e) => setPhase(e.target.value as "P" | "S")} options={[{ value: "P", label: "P" }, { value: "S", label: "S" }]} />
        </label>
        <label className="flex min-w-[9rem] flex-1 flex-col gap-[var(--d-label-gap)] font-medium text-fg-muted">
          {t("stackAlign")}
          <Select fieldSize="xs" value={align} onChange={(e) => setAlign(e.target.value as Align)} options={[{ value: "picks", label: t("alignPicks") }, { value: "cc", label: t("alignCc") }]} />
        </label>
        <label className="flex min-w-[9rem] flex-1 flex-col gap-[var(--d-label-gap)] font-medium text-fg-muted">
          {t("stackMethod")}
          <Select fieldSize="xs" value={method} onChange={(e) => setMethod(e.target.value as StackMethod)} options={[{ value: "linear", label: t("methodLinear") }, { value: "pws", label: t("methodPws") }]} />
        </label>
      </div>
      <fieldset className="m-0 flex flex-wrap gap-x-3 gap-y-0.5 border-0 p-0">
        <legend className="mb-0.5 text-xs font-medium text-fg-muted">{t("stackChannels", { count: sids.length })}</legend>
        {channels.map((c) => (
          <Checkbox size="xs" key={c.sid} checked={selected.includes(c.sid)} onChange={(on) => toggle(c.sid, on)}>
            <span className="text-xs">
              {c.label}
              {anchorOf(c.sid) === null && <span className="text-fg-muted"> · {t("noPick")}</span>}
            </span>
          </Checkbox>
        ))}
      </fieldset>
      <p className="text-xs text-fg-muted">{t("stackHint", { pre: formatNumber(PRE_MS / 1000), post: formatNumber(POST_MS / 1000), lo: formatHz(band[0]), hi: formatHz(band[1]) })}</p>
      {sids.length < 2 ? (
        <p className="text-fg-muted">{t("stackNeedTwo")}</p>
      ) : res.data?.status === "no-data" ? (
        <p className="text-fg-muted">{t("stackNoData")}</p>
      ) : (
        d && (
          <figure className="m-0 flex flex-col gap-0.5">
            <figcaption className="sr-only">{t("stackLabel", { count: d.used, method: method === "pws" ? t("methodPws") : t("methodLinear") })}</figcaption>
            <Row label={method === "pws" ? t("methodPws") : t("methodLinear")} sub={t("stackUsed", { count: d.used })} y={d.stack} w={plotW} h={64} color="var(--c-accent)" fill={method === "pws" ? d.coherence : null} bold />
            {sids.map((sid) => {
              const w = d.windows[sids.indexOf(sid)] ?? null;
              const k = sids.indexOf(sid);
              const cc = d.cc[k];
              const sub = w ? `${formatNumber(d.shiftsMs[k]!, { maximumFractionDigits: 0, signDisplay: "exceptZero" })} ms${cc !== null && cc !== undefined ? ` · cc ${formatNumber(cc, { maximumFractionDigits: 2 })}` : ""}` : t("none");
              return <Row key={sid} label={labelOf(sid)} sub={sub} y={w} w={plotW} h={26} color="var(--c-fg-muted)" />;
            })}
          </figure>
        )
      )}
    </div>
  );
}

function Row({ label, sub, y, w, h, color, fill, bold }: { label: string; sub: string; y: Float32Array | null; w: number; h: number; color: string; fill?: Float32Array | null; bold?: boolean }) {
  let d = "";
  let peak = 0;
  if (y) for (let i = 0; i < y.length; i++) peak = Math.max(peak, Math.abs(y[i]!));
  if (y && y.length > 1) for (let i = 0; i < y.length; i++) d += `${i ? "L" : "M"}${((i / (y.length - 1)) * w).toFixed(1)},${(h / 2 - (peak > 0 ? y[i]! / peak : 0) * (h / 2) * 0.9).toFixed(1)}`;
  let area = "";
  if (fill && fill.length > 1) {
    area = `M0,${h}`;
    for (let i = 0; i < fill.length; i++) area += `L${((i / (fill.length - 1)) * w).toFixed(1)},${(h - fill[i]! * h).toFixed(1)}`;
    area += `L${w},${h}Z`;
  }
  const pick = (PRE_MS / (PRE_MS + POST_MS)) * w;
  return (
    <div className="flex items-center gap-2">
      <div className="w-[8.5rem] shrink-0 truncate text-xs">
        <div className={bold ? "font-semibold text-fg" : "text-fg"}>{label}</div>
        <div className="truncate tabular-nums text-fg-muted">{sub}</div>
      </div>
      <svg aria-hidden width={w} height={h} className="block">
        {area && <path d={area} fill="color-mix(in srgb, var(--c-teal) 14%, transparent)" />}
        <line x1={pick} x2={pick} y1={0} y2={h} stroke="var(--c-bad)" strokeDasharray="3 2" />
        <path d={d} fill="none" stroke={color} strokeWidth={bold ? 1.5 : 1} />
      </svg>
    </div>
  );
}
