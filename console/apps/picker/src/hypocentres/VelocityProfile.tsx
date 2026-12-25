/** The volcano's velocity model: Vp and Vs as step lines against depth, with its name and whether it is calibrated. */
import { formatNumber, useT } from "@openkaldera/app-sdk";
import { Badge, Card, CardHeader, Table, Td, Th } from "@openkaldera/ui";
import { pickerMessages } from "../messages";
import { ticks } from "./geometry";
import { useWidth } from "./marks";
import { profileBottom, profileSteps, stepLine, type VelocityModel } from "./velocity";

const M = { l: 40, r: 30, t: 22, b: 22 };

type Props = { model: VelocityModel; maxDepthKm?: number | null; summitKm: number };

export function VelocityBadge({ model }: { model: VelocityModel }) {
  const t = useT(pickerMessages);
  return model.uniform ? <Badge>{t("uniformModel")}</Badge> : <Badge tone={model.calibrated ? "ok" : "warn"}>{model.calibrated ? t("calibrated") : t("uncalibrated")}</Badge>;
}

/** The model on its own card, the chart beside the layer table: for a page without located events. */
export function VelocityCard(p: Props) {
  const t = useT(pickerMessages);
  return (
    <Card>
      <CardHeader title={t("velocityModel")} description={t("velocityModelDescription")} actions={<VelocityBadge model={p.model} />} />
      <div className="px-[min(1rem,var(--d-pad))] pb-[min(0.75rem,var(--d-pad))]">
        <VelocityProfile {...p} />
      </div>
    </Card>
  );
}

/** The chart in `height` pixels, and its layers beside it, or under it in a narrow panel. */
export function VelocityProfile({ model, maxDepthKm, summitKm, height = 268 }: Props & { height?: number }) {
  const t = useT(pickerMessages);
  const [ref, w] = useWidth(220);
  const steps = profileSteps(model.layers, profileBottom(model.layers, maxDepthKm));
  const h = height - 28;
  const iw = Math.min(w, 360) - M.l - M.r;
  const ih = h - M.t - M.b;
  const top = Math.min(-summitKm, ...steps.map((s) => s.top));
  const bottom = Math.max(...steps.map((s) => s.bottom));
  const vmax = Math.ceil(Math.max(...steps.map((s) => s.vp)) + 0.5);
  const sv = (v: number) => M.l + (v / vmax) * iw;
  const sd = (d: number) => M.t + ((d - top) / (bottom - top)) * ih;
  const path = (key: "vp" | "vs") => stepLine(steps, key).map(([v, d], i) => `${i ? "L" : "M"} ${sv(v).toFixed(1)} ${sd(d).toFixed(1)}`).join(" ");
  const last = steps[steps.length - 1]!;
  const name = model.uniform ? t("uniformModel") : model.name;
  return (
    <div className="flex flex-wrap gap-x-[var(--d-gap-l)] gap-y-[var(--d-gap-s)]">
      <div ref={ref} className="w-[22rem] max-w-full">
        <div className="flex h-7 items-baseline gap-x-2 text-sm">
          <span className="shrink-0 whitespace-nowrap font-mono font-semibold text-fg">{name}</span>
          {(model.uniform || !model.calibrated) && <span className="truncate text-xs text-fg-muted">{model.uniform ? t("uniformHint") : t("uncalibratedHint")}</span>}
        </div>
        <svg role="img" aria-label={t("velocityLabel", { name, n: steps.length })} width={iw + M.l + M.r} height={h} className="block max-w-full font-sans">
          {ticks(top, bottom, Math.max(2, Math.min(5, Math.floor(ih / 24)))).map((d) => (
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
        <div className="min-w-[15rem] flex-1 overflow-x-auto">
          <Layers steps={steps} />
        </div>
      )}
    </div>
  );
}

function Layers({ steps }: { steps: ReturnType<typeof profileSteps> }) {
  const t = useT(pickerMessages);
  const f = (v: number, d = 2) => formatNumber(v, { maximumFractionDigits: d });
  return (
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
  );
}
