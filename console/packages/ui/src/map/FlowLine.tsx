import type { CSSProperties } from "react";
import type { XY } from "./layout";

/**
 * flowing: data arrives. weak: data arrives over a poor link. silent: no data arrives. down: the link is broken.
 */
export type LinkFlow = "flowing" | "weak" | "silent" | "down";

const COLOUR: Record<LinkFlow, string> = { flowing: "var(--c-ok)", weak: "var(--c-warn)", silent: "var(--c-warn)", down: "var(--c-bad)" };

/**
 * A link drawn by its data flow: dashes move towards the end of `d` only while data arrives. Without motion the
 * marks still tell the states apart: a pause sign when silent, a cross when down.
 */
export function FlowLine({ d, mid, flow, unit = 1, still = false }: { d: string; mid: XY; flow: LinkFlow; unit?: number; still?: boolean }) {
  const colour = COLOUR[flow];
  const moves = !still && (flow === "flowing" || flow === "weak");
  return (
    <g data-flow={flow} data-moving={moves || undefined} fill="none" style={{ stroke: colour }}>
      {flow !== "silent" && <path d={d} strokeWidth={(flow === "down" ? 3.5 : 6) * unit} strokeOpacity={flow === "down" ? 1 : 0.25} />}
      {flow !== "down" && (
        <path
          d={d}
          strokeWidth={3 * unit}
          strokeDasharray={flow === "silent" ? `${4 * unit} ${8 * unit}` : `${12 * unit} ${8 * unit}`}
          className={moves ? (flow === "weak" ? "motion-safe:animate-[link-flow_2.4s_steps(24)_infinite]" : "motion-safe:animate-[link-flow_1s_steps(20)_infinite]") : undefined}
          style={{ "--link-flow": `${-20 * unit}px` } as CSSProperties}
        />
      )}
      {(flow === "silent" || flow === "down") && (
        <g transform={`translate(${mid.x} ${mid.y}) scale(${unit})`} strokeLinecap="round">
          <circle r={9} fill="var(--c-surface)" strokeWidth={2} />
          <path d={flow === "down" ? "M-3.5,-3.5 L3.5,3.5 M3.5,-3.5 L-3.5,3.5" : "M-2.5,-3.5 V3.5 M2.5,-3.5 V3.5"} strokeWidth={2.2} />
        </g>
      )}
    </g>
  );
}
