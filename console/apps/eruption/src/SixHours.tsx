import type { ReactNode } from "react";
import { formatNumber } from "@openkaldera/app-sdk";
import type { Series } from "@openkaldera/sdk";
import { Card, CardHeader } from "@openkaldera/ui";
import type { PartState, Seismicity } from "./api";
import { HOUR, trend, type Plume } from "./model";
import { useET, type Clock } from "./shared";

const W = 1000;
export type Mark = { at: number; label: string; tone: "bad" | "warn"; dashed: boolean };

export function SixHours({ from, to, marks, rsam, quakes, plume, clock }: {
  from: number;
  to: number;
  marks: Mark[];
  rsam: { station: string | null; series: Series | null | undefined; state: PartState };
  quakes: { data: Seismicity | undefined; state: PartState };
  plume: { points: Plume[]; state: PartState };
  clock: Clock;
}) {
  const t = useET();
  const x = (ms: number) => ((ms - from) / (to - from)) * W;
  const shown = marks.filter((m) => m.at >= from && m.at <= to);
  const num = (v: number) => formatNumber(v, { maximumFractionDigits: 0 });

  const rs = (rsam.series?.points ?? []).map((p) => ({ t: Date.parse(p.t), v: (p.min + p.max) / 2 })).filter((p) => p.t >= from && p.t <= to);
  const rsMax = Math.max(1, ...rs.map((p) => p.v));
  const gap = Math.max(5 * 60_000, rs.length > 1 ? 3 * ((rs.at(-1)!.t - rs[0]!.t) / (rs.length - 1)) : 0);
  const rsPath = rs.map((p, i) => `${i && p.t - rs[i - 1]!.t <= gap ? "L" : "M"}${x(p.t).toFixed(1)},${(84 - (p.v / rsMax) * 78).toFixed(1)}`).join("");
  const rsWord = { rising: "rsamRising", falling: "rsamFalling", steady: "rsamSteady" } as const;

  const bars = (quakes.data?.bins ?? []).map((b, i) => ({ t: Date.parse(b), n: quakes.data?.total.counts[i] ?? 0 })).filter((b) => b.t + HOUR > from && b.t < to);
  const qMax = Math.max(1, ...bars.map((b) => b.n));
  const pts = plume.points.filter((p) => Date.parse(p.at) >= from);
  const pMax = Math.max(1, ...pts.map((p) => p.height));
  const lastPlume = pts.at(-1);

  const lane = (title: string, value: string, label: string, h: number, state: PartState, drawn: boolean, children: ReactNode) => (
    <div style={{ flexGrow: h }} className="flex basis-0 items-center gap-3 px-4 py-2 max-lg:basis-auto">
      <div className="w-32 shrink-0">
        <p className="text-sm font-semibold text-fg">{title}</p>
        <p className="text-xs tabular-nums text-fg-muted">{value}</p>
        {drawn && state === "down" && <p className="text-xs font-medium text-warn">{t("laneDown")}</p>}
      </div>
      <div className="relative min-w-0 flex-1 self-stretch" style={{ minHeight: h }}>
      {drawn ? (
        <svg role="img" aria-label={label} viewBox={`0 0 ${W} ${h}`} preserveAspectRatio="none" className="absolute inset-0 size-full rounded bg-surface-2/60">
          {children}
          {shown.map((m) => (
            <line key={m.label} x1={x(m.at)} x2={x(m.at)} y1={0} y2={h} stroke={`var(--c-${m.tone})`} strokeWidth={2} strokeDasharray={m.dashed ? "4 3" : undefined} vectorEffect="non-scaling-stroke" />
          ))}
        </svg>
      ) : (
        <p className="absolute inset-0 flex items-center rounded border border-dashed border-line px-3 text-xs text-fg-muted">
          {t(state === "loading" ? "loading" : state === "down" ? "laneDown" : state === "forbidden" ? "laneForbidden" : "laneNone")}
        </p>
      )}
      </div>
    </div>
  );
  return (
    <Card className="flex flex-col lg:flex-[3_1_0px]">
      <CardHeader title={t("sixHours")} />
      {shown.length > 0 && (
        <ul className="flex flex-wrap gap-x-4 gap-y-1 px-4 pt-2 text-xs text-fg-muted">
          {shown.map((m) => (
            <li key={m.label} className="flex items-center gap-1.5">
              <svg aria-hidden width="2" height="12"><line x1="1" x2="1" y1="0" y2="12" stroke={`var(--c-${m.tone})`} strokeWidth="2" strokeDasharray={m.dashed ? "4 3" : undefined} /></svg>
              {m.label}
            </li>
          ))}
        </ul>
      )}
      <div className="flex flex-col divide-y divide-line lg:flex-1">
        {lane(
          rsam.station ? t("rsam", { station: rsam.station }) : t("rsamPlain"),
          rs.length ? t(rsWord[trend(rs)], { value: num(rs.at(-1)!.v) }) : "",
          rs.length ? t("laneRsamLabel", { station: rsam.station ?? "", first: num(rs[0]!.v), last: num(rs.at(-1)!.v), max: num(rsMax) }) : "",
          88, rsam.state, rs.length > 0,
          <path d={rsPath} fill="none" stroke="var(--c-accent)" strokeWidth={1.6} vectorEffect="non-scaling-stroke" />,
        )}
        {lane(
          t("earthquakes"),
          bars.length ? t("quakesNow", { count: bars.at(-1)!.n, time: clock(bars.at(-1)!.t) }) : "",
          t("laneQuakesLabel", { values: bars.map((b) => `${clock(b.t)} ${b.n}`).join(", ") }),
          56, quakes.state, bars.length > 0,
          bars.map((b) => {
            const a = Math.max(0, x(b.t)) + 2;
            const z = Math.min(W, x(b.t + HOUR)) - 2;
            const h = (b.n / qMax) * 50;
            return <rect key={b.t} x={a} y={56 - h} width={Math.max(1, z - a)} height={h} fill="var(--c-fg-muted)" />;
          }),
        )}
        {lane(
          t("plume"),
          lastPlume ? t("plumeValue", { height: num(lastPlume.height) }) : plume.state === "ok" ? t("plumeNone") : "",
          t("lanePlumeLabel", { values: pts.map((p) => `${clock(p.at)} ${num(p.height)}`).join(", ") }),
          56, plume.state, pts.length > 0,
          pts.map((p, i) => {
            const h = (p.height / pMax) * 50;
            return <rect key={`${p.at}-${i}`} x={Math.min(W - 8, Math.max(0, x(Date.parse(p.at)) - 4))} y={56 - h} width={8} height={h} fill="var(--c-ok)" />;
          }),
        )}
      </div>
      <div aria-hidden className="flex shrink-0 gap-3 px-4 pb-2">
        <span className="w-32 shrink-0" />
        <span className="flex min-w-0 flex-1 justify-between text-xs tabular-nums text-fg-muted">
          {[0, 1, 2, 3].map((i) => <span key={i}>{clock(from + (i * (to - from)) / 3)}</span>)}
        </span>
      </div>
    </Card>
  );
}
