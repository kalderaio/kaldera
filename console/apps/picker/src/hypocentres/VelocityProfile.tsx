/** The volcano's velocity model: Vp and Vs as step lines against depth, with its name and whether it is calibrated. */
import clsx from "clsx";
import { formatNumber, useT } from "@kalderaio/app-sdk";
import { Badge, Card, CardHeader, Table, Td, Th } from "@kalderaio/ui";
import { pickerMessages } from "../messages";
import { ticks } from "./geometry";
import { useWidth } from "./marks";
import { profileBottom, profileSteps, stepLine, type VelocityModel } from "./velocity";

const M = { l: 40, r: 30, t: 22, b: 22 };

/** `wide` spans a row: the chart beside the layer table rather than above it. */
export function VelocityProfile({ model, maxDepthKm, summitKm, wide = false }: { model: VelocityModel; maxDepthKm?: number | null; summitKm: number; wide?: boolean }) {
  const t = useT(pickerMessages);
  const [ref, w] = useWidth(220);
  const steps = profileSteps(model.layers, profileBottom(model.layers, maxDepthKm));
  const h = 240;
  const iw = Math.min(w, 360) - M.l - M.r;
  const ih = h - M.t - M.b;
  const top = Math.min(-summitKm, ...steps.map((s) => s.top));
  const bottom = Math.max(...steps.map((s) => s.bottom));
  const vmax = Math.ceil(Math.max(...steps.map((s) => s.vp)) + 0.5);
  const sv = (v: number) => M.l + (v / vmax) * iw;
  const sd = (d: number) => M.t + ((d - top) / (bottom - top)) * ih;
  const path = (key: "vp" | "vs") => stepLine(steps, key).map(([v, d], i) => `${i ? "L" : "M"} ${sv(v).toFixed(1)} ${sd(d).toFixed(1)}`).join(" ");
  const last = steps[steps.length - 1]!;
  const f = (v: number, d = 2) => formatNumber(v, { maximumFractionDigits: d });
  const name = model.uniform ? t("uniformModel") : model.name;
  return (
    <Card>
      <CardHeader
        title={t("velocityModel")}
        description={t("velocityModelDescription")}
        actions={model.uniform ? <Badge>{t("uniformModel")}</Badge> : <Badge tone={model.calibrated ? "ok" : "warn"}>{model.calibrated ? t("calibrated") : t("uncalibrated")}</Badge>}
      />
      <div className={clsx(wide && !model.uniform && "md:grid md:grid-cols-[minmax(0,24rem)_minmax(0,1fr)]")}>
        <div ref={ref} className="px-[min(1rem,var(--d-pad))] pb-[min(0.75rem,var(--d-pad))] pt-[min(0.75rem,var(--d-pad))]">
          <div className="mb-2 flex flex-wrap items-baseline gap-x-2 text-sm">
            <span className="font-mono font-semibold text-fg">{name}</span>
            {(model.uniform || !model.calibrated) && <span className="text-xs text-fg-muted">{model.uniform ? t("uniformHint") : t("uncalibratedHint")}</span>}
          </div>
          <svg role="img" aria-label={t("velocityLabel", { name, n: steps.length })} width={iw + M.l + M.r} height={h} className="block max-w-full font-sans">
            {ticks(top, bottom, 5).map((d) => (
              <g key={d}>
                <line x1={M.l} x2={M.l + iw} y1={sd(d)} y2={sd(d)} stroke="var(--c-line)" strokeWidth={d === 0 ? 1.2 : 0.6} />
                <text x={M.l - 6} y={sd(d) + 4} textAnchor="end" className="fill-fg-muted text-xs tabular-nums">{d}</text>
              </g>
            ))}
            {ticks(0, vmax, 4).map((v) => (
              <text key={v} x={sv(v)} y={M.t - 8} textAnchor="middle" className="fill-fg-muted text-xs tabular-nums">{v}</text>
            ))}
            <text x={M.l + iw + 4} y={M.t - 8} className="fill-fg-muted text-xs">{t("axisVelocity")}</text>
            <text x={4} y={h - 4} className="fill-fg-muted text-xs">{t("axisDepth")}</text>
            <line x1={M.l} x2={M.l + iw} y1={sd(-summitKm)} y2={sd(-summitKm)} stroke="var(--c-fg-muted)" strokeDasharray="2 4" />
            <path d={path("vs")} fill="none" stroke="var(--c-teal)" strokeWidth={2} />
            <path d={path("vp")} fill="none" stroke="var(--c-accent)" strokeWidth={2} />
            <text x={sv(last.vs) + 4} y={sd(last.bottom) - 4} className="fill-fg text-xs font-semibold">{t("lineVs")}</text>
            <text x={sv(last.vp) + 4} y={sd(last.bottom) - 4} className="fill-fg text-xs font-semibold">{t("lineVp")}</text>
          </svg>
        </div>
        {!model.uniform && (
          <div className={clsx("overflow-x-auto border-t border-line", wide && "md:border-l md:border-t-0")}>
            <Table label={t("layersTable")}>
              <thead>
                <tr>
                  <Th align="right">{t("colTop")}</Th>
                  <Th align="right">{t("colVp")}</Th>
                  <Th align="right">{t("colVs")}</Th>
                  <Th align="right">{t("colVpVs")}</Th>
                </tr>
              </thead>
              <tbody>
                {steps.map((s) => (
                  <tr key={s.top}>
                    <Td align="right"><span className="font-mono tabular-nums">{f(s.top, 1)}</span></Td>
                    <Td align="right"><span className="font-mono tabular-nums">{f(s.vp)}</span></Td>
                    <Td align="right"><span className="font-mono tabular-nums">{f(s.vs)}</span></Td>
                    <Td align="right"><span className="font-mono tabular-nums">{f(s.vpVs)}</span></Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </div>
        )}
      </div>
    </Card>
  );
}
