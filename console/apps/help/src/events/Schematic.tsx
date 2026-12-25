/** A type's schematic waveform as an SVG trace in the type's colour, with a time scale under it. */
import { useMemo } from "react";
import { useT } from "@openkaldera/app-sdk";
import type { Signature } from "../content/types";
import { helpMessages } from "../messages";
import { pathOf, schematic } from "./signal";

export function Schematic({ code, sig, color, height = 56, label }: { code: string; sig: Signature; color: string; height?: number; label?: boolean }) {
  const t = useT(helpMessages);
  const W = 320;
  const d = useMemo(() => pathOf(schematic(code, sig), W, height), [code, sig, height]);
  const desc = t("schematicLabel", { type: code, onset: sig.onset === "impulsive" ? t("onsetImpulsive") : t("onsetEmergent"), seconds: sig.seconds, lo: sig.band[0], hi: sig.band[1] });
  return (
    <svg viewBox={`0 0 ${W} ${height}`} preserveAspectRatio="none" role="img" aria-label={desc} className="block h-auto w-full" style={{ height }}>
      <line x1={0} x2={W} y1={height / 2} y2={height / 2} className="stroke-line" strokeWidth={1} vectorEffect="non-scaling-stroke" />
      <path d={d} fill="none" stroke={color} strokeWidth={1.25} strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
      {label && <title>{desc}</title>}
    </svg>
  );
}

/** The dominant band on a 0–20 Hz scale. */
export function BandBar({ band, color }: { band: [number, number]; color: string }) {
  const t = useT(helpMessages);
  const max = 20;
  const lo = Math.min(max, band[0]);
  const hi = Math.min(max, band[1]);
  return (
    <div className="flex items-center gap-2" aria-label={`${t("spectrumLabel")}: ${t("band", { lo: band[0], hi: band[1] })}`} role="img">
      <div className="relative h-1.5 flex-1 rounded-full bg-surface-2">
        <div className="absolute inset-y-0 rounded-full" style={{ left: `${(lo / max) * 100}%`, width: `${Math.max(2, ((hi - lo) / max) * 100)}%`, backgroundColor: color }} />
      </div>
      <span className="w-16 shrink-0 text-end text-xs tabular-nums text-fg-muted">{t("band", { lo: band[0], hi: band[1] })}</span>
    </div>
  );
}
