/** The document's charts: one small row per series over a shared time axis, drawn for black-and-white print as well as screen. */
import type { Block, Report, ReportDocument } from "../api/schemas";
import { docDate, docNumber, WORDS } from "./words";

const W = 660;
const RIGHT = 8;
const DAY = 86_400_000;

type Row = { title: string; t: number[]; v: (number | null)[]; bars: boolean; digits: number };

export function DocChart({ block, doc, report }: { block: Block; doc: ReportDocument; report: Report }) {
  const w = WORDS[doc.language];
  const f = figure(block, doc, report);
  if (!f || !f.rows.some((r) => r.v.some((v) => v !== null))) return <NoData text={w.noData} />;
  const { rows, from, to, step } = f;
  const LEFT = Math.max(...rows.map((r) => r.digits)) > 0 ? 66 : 44;
  const rowH = rows.length > 6 ? 46 : rows.length > 1 ? 62 : 120;
  const H = rows.length * rowH + 20;
  const x = (t: number) => LEFT + ((t - from) / (to - from)) * (W - LEFT - RIGHT);
  const ticks = dayTicks(from, to, report.timezone);
  return (
    <svg role="img" aria-label={`${f.unit}: ${rows.map((r) => r.title).join(", ")}`} viewBox={`0 0 ${W} ${H}`} className="block h-auto w-full" fontSize={11}>
      {ticks.map((t) => (
        <g key={t}>
          <line x1={x(t)} x2={x(t)} y1={4} y2={H - 18} stroke="#e3e6ec" />
          <text x={x(t)} y={H - 5} textAnchor="middle" fill="#444">{docDate(new Date(t).toISOString(), doc.language, report.timezone, true)}</text>
        </g>
      ))}
      {rows.map((r, i) => {
        const top = i * rowH + 16;
        const base = (i + 1) * rowH - 4;
        const seen = r.v.filter((v): v is number => v !== null);
        const hi = Math.max(...seen, r.bars ? 1 : -Infinity);
        const lo = r.bars ? 0 : Math.min(...seen);
        const span = hi - lo || 0.001;
        const y = (v: number) => base - ((v - lo) / span) * (base - top);
        const width = Math.max(1, (step / (to - from)) * (W - LEFT - RIGHT) - 1);
        return (
          <g key={r.title}>
            <text x={LEFT + 2} y={top - 5} fill="#111" fontWeight={600}>{r.title}</text>
            {seen.length > 0 && (
              <>
                <text x={LEFT - 5} y={top + 4} textAnchor="end" fill="#444">{docNumber(hi, doc.language, r.digits)}</text>
                <text x={LEFT - 5} y={base} textAnchor="end" fill="#444">{docNumber(lo, doc.language, r.digits)}</text>
              </>
            )}
            <line x1={LEFT} x2={W - RIGHT} y1={base} y2={base} stroke="#9aa1b0" />
            {r.bars
              ? r.v.map((v, k) => (v ? <rect key={k} x={x(r.t[k]!)} width={width} y={y(v)} height={base - y(v)} fill="#2f4bc4" /> : null))
              : (
                <>
                  <polyline fill="none" stroke="#2f4bc4" strokeWidth={1.2} points={r.v.flatMap((v, k) => (v === null ? [] : [`${x(r.t[k]!)},${y(v)}`])).join(" ")} />
                  {r.v.map((v, k) => (v === null ? null : <circle key={k} cx={x(r.t[k]!)} cy={y(v)} r={1.6} fill="#2f4bc4" />))}
                </>
              )}
          </g>
        );
      })}
    </svg>
  );
}

export const NoData = ({ text }: { text: string }) => <p className="border border-dashed border-line py-4 text-center text-sm text-fg-muted">{text}</p>;

function figure(b: Block, doc: ReportDocument, r: Report): { rows: Row[]; from: number; to: number; step: number; unit: string } | null {
  const w = WORDS[doc.language];
  const s = r.data;
  if (!s) return null;
  const start = Date.parse(r.period_start);
  const end = Date.parse(r.period_end);
  const bins = s.bins.map(Date.parse);
  const step = s.bin === "hour" ? DAY / 24 : DAY;
  const byName = (code: string) => (doc.type_names[code] ? `${doc.type_names[code]} (${code})` : code);
  if (b.show === "quakes") {
    const long = !!b.days && !!doc.trend;
    if (!long && s.seismicity.status !== "ok") return null;
    const from = long ? end - b.days! * DAY : start;
    const days = long ? doc.trend!.days.map(Date.parse) : bins;
    const counts = long ? doc.trend!.counts : s.seismicity.counts;
    const keep = days.flatMap((t, i) => (t >= from - DAY / 2 ? [i] : []));
    const codes = Object.keys(counts).filter((c) => keep.some((i) => counts[c]![i]));
    return {
      rows: ordered(codes, doc).map((c) => ({ title: byName(c), t: keep.map((i) => days[i]!), v: keep.map((i) => counts[c]![i] ?? 0), bars: true, digits: 0 })),
      from: long ? (days[keep[0] ?? 0] ?? from) : start,
      to: end,
      step: long ? DAY : step,
      unit: long || s.bin === "day" ? w.quakesPerDay : w.quakesPerHour,
    };
  }
  if (b.show === "lines") {
    const from = b.days ? Math.min(start, end - b.days * DAY) : start;
    const rows = (b.lines ?? []).flatMap((id): Row[] => {
      const l = doc.lines.find((x) => x.id === id);
      if (!l) return [];
      const keep = l.t.flatMap((t, i) => (Date.parse(t) >= from ? [i] : []));
      return [{ title: l.title || id, t: keep.map((i) => Date.parse(l.t[i]!)), v: keep.map((i) => l.m[i]!), bars: false, digits: 3 }];
    });
    return { rows, from, to: end, step: DAY, unit: w.metres };
  }
  if (b.show === "rain") {
    if (s.lahar.status !== "ok") return null;
    return { rows: s.lahar.rain.slice(0, 8).map((x) => ({ title: x.display_name || x.river, t: bins, v: x.mm, bars: true, digits: 0 })), from: start, to: end, step, unit: w.rainMm };
  }
  if (!s.observations.entries) return null;
  return { rows: [{ title: w.plume, t: bins, v: s.observations.plume_height_m, bars: true, digits: 0 }], from: start, to: end, step, unit: w.plume };
}

/** Types as the platform lists them, then any it no longer names. */
export function ordered(codes: string[], doc: ReportDocument): string[] {
  const known = Object.keys(doc.type_names);
  const at = (c: string) => (known.includes(c) ? known.indexOf(c) : known.length);
  return [...codes].sort((a, b) => at(a) - at(b) || a.localeCompare(b));
}

/** Local midnights, at most about eight of them. */
function dayTicks(from: number, to: number, timeZone: string): number[] {
  const every = Math.max(1, Math.ceil((to - from) / DAY / 8));
  const hours = Number(new Intl.DateTimeFormat("en-GB", { hour: "numeric", hourCycle: "h23", timeZone }).format(from));
  const first = from - hours * 3_600_000;
  const out: number[] = [];
  for (let t = first; t < to; t += every * DAY) if (t >= from) out.push(t);
  return out;
}
