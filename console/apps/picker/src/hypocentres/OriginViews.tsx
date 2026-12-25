/** The origin-view controls and the parts of compare mode: its legend and its table. */
import clsx from "clsx";
import { Link } from "react-router";
import { formatNumber, useT } from "@kalderaio/app-sdk";
import { Card, CardHeader, Table, Td, Th } from "@kalderaio/ui";
import { zoneLabel } from "@kalderaio/wavecharts";
import { pickerMessages } from "../messages";
import { localTime } from "../shared/util";
import type { Placed } from "./marks";

export function CompareLegend() {
  const t = useT(pickerMessages);
  return (
    <ul aria-label={t("legendLabel")} className="mb-[var(--d-gap-s)] flex flex-wrap items-center gap-x-[min(1.25rem,var(--d-gap-l))] gap-y-1 text-xs text-fg-muted">
      <li className="inline-flex items-center gap-1.5">
        <svg aria-hidden width={12} height={12}><circle cx={6} cy={6} r={4.5} fill="none" stroke="var(--c-fg-muted)" strokeWidth={1.5} /></svg>
        {t("legendAbsolute")}
      </li>
      <li className="inline-flex items-center gap-1.5">
        <svg aria-hidden width={12} height={12}><circle cx={6} cy={6} r={4.5} fill="var(--c-fg-muted)" /></svg>
        {t("legendRelocated")}
      </li>
      <li className="inline-flex items-center gap-1.5">
        <svg aria-hidden width={34} height={12}>
          <circle cx={5} cy={6} r={3.5} fill="none" stroke="var(--c-fg-muted)" strokeWidth={1.2} />
          <line x1={9} x2={25} y1={6} y2={6} stroke="var(--c-fg-muted)" strokeWidth={0.9} />
          <circle cx={29} cy={6} r={3.5} fill="var(--c-fg-muted)" />
        </svg>
        {t("legendShift")}
      </li>
      <li>{t("legendAlone")}</li>
    </ul>
  );
}

/** Which methods the drawn origins come from, so a mixed view is never mistaken for one method. */
export function MethodsInView({ placed }: { placed: Placed[] }) {
  const t = useT(pickerMessages);
  const counts = new Map<string, number>();
  for (const p of placed) if (p.method) counts.set(p.method, (counts.get(p.method) ?? 0) + 1);
  if (!counts.size) return null;
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      <span>{t("methodsInView")}:</span>
      {[...counts].sort((a, b) => b[1] - a[1]).map(([m, n]) => (
        <span key={m} className="rounded-md bg-surface-2 px-1.5 py-0.5 font-mono text-fg">
          {m} <span className="tabular-nums text-fg-muted">{formatNumber(n)}</span>
        </span>
      ))}
    </span>
  );
}

export function CompareTable({ pairs, tz, hover, setHover }: { pairs: [Placed, Placed | null][]; tz: string; hover: string | null; setHover: (id: string | null) => void }) {
  const t = useT(pickerMessages);
  const d2 = (v: number) => v.toFixed(2);
  return (
    <Card className="mt-[var(--d-gap)]">
      <CardHeader title={t("compareTable")} description={t("compareTableDescription")} />
      <div className="max-h-[420px] overflow-y-auto">
        <Table label={t("compareTable")}>
          <thead>
            <tr>
              <Th>{t("colTime", { zone: zoneLabel(tz) })}</Th>
              <Th>{t("colType")}</Th>
              <Th align="right">{t("colAbsDepth")}</Th>
              <Th align="right">{t("colRelDepth")}</Th>
              <Th align="right">{t("colShift")}</Th>
              <Th>{t("colOrigin")}</Th>
            </tr>
          </thead>
          <tbody>
            {[...pairs].reverse().slice(0, 200).map(([a, r]) => (
              <tr key={a.id} className={clsx(hover === a.id && "bg-accent-soft")} onMouseEnter={() => setHover(a.id)} onMouseLeave={() => setHover(null)}>
                <Td>
                  <Link className="font-mono text-sm tabular-nums text-link hover:underline" to={`../events/${a.id}`}>{localTime(a.t, tz)}</Link>
                </Td>
                <Td>
                  <span className="inline-flex items-center gap-1.5"><span aria-hidden className="size-2 rounded-full" style={{ backgroundColor: a.color }} />{a.type}</span>
                </Td>
                <Td align="right"><span className="font-mono tabular-nums">{d2(a.depth_km)}</span></Td>
                <Td align="right"><span className="font-mono tabular-nums">{r ? d2(r.depth_km) : "–"}</span></Td>
                <Td align="right"><span className="font-mono tabular-nums">{r ? d2(Math.hypot(r.x - a.x, r.y - a.y)) : "–"}</span></Td>
                <Td><span className="text-xs text-fg-muted" title={[a.desc, r?.desc].filter(Boolean).join("\n") || undefined}>{[a.method, r?.method].filter(Boolean).join(" → ") || "–"}</span></Td>
              </tr>
            ))}
          </tbody>
        </Table>
      </div>
    </Card>
  );
}
