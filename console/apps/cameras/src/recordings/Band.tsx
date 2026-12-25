import { useRef, useState, type PointerEvent } from "react";
import type { Clip } from "./api";
import { CLIP_TONE, covered, dragWindow, fracAt, gapBoxes, spanBoxes, timeAt, type Box } from "./model";
import { fmt } from "../text";

const TONE_BG = { ok: "bg-ok", warn: "bg-warn", bad: "bg-bad", info: "bg-info", neutral: "bg-fg-muted" } as const;
const pct = (f: number) => `${f * 100}%`;
const HATCH = "repeating-linear-gradient(135deg, transparent 0 3px, var(--c-line) 3px 4px)";

/**
 * What one camera's rolling buffer holds across the window, oldest on the left and now on the right: recorded
 * spans filled, gaps hatched, clip requests as brackets above. Dragging across it picks a clip window.
 */
export function Band({
  spans,
  clips,
  from,
  to,
  label,
  onPick,
}: {
  spans: { from: string; to: string }[];
  clips: Clip[];
  from: number;
  to: number;
  label: (coveredPct: number, gaps: number) => string;
  onPick?: (w: { from: number; to: number }) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ a: number; b: number } | null>(null);
  const boxes = spanBoxes(spans, from, to);
  const gaps = gapBoxes(boxes);
  const at = (e: PointerEvent) => {
    const r = ref.current!.getBoundingClientRect();
    const f = r.width ? (e.clientX - r.left) / r.width : 0;
    return timeAt(document.documentElement.dir === "rtl" ? 1 - f : f, from, to);
  };
  const sel = drag ? dragWindow(drag.a, drag.b) : null;
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <div aria-hidden className="relative h-2">
        {clips.map((c) => (
          <Marker key={c.id} box={{ left: fracAt(Date.parse(c.from), from, to), width: fracAt(Date.parse(c.to), from, to) - fracAt(Date.parse(c.from), from, to) }} tone={TONE_BG[CLIP_TONE[c.state]]} />
        ))}
      </div>
      <div
        ref={ref}
        role="img"
        aria-label={label(Math.round(covered(boxes) * 100), gaps.length)}
        className={`relative h-6 overflow-hidden rounded-sm border border-line bg-surface-2 ${onPick ? "cursor-crosshair touch-none" : ""}`}
        onPointerDown={
          onPick
            ? (e) => {
                if (e.button !== 0) return;
                e.currentTarget.setPointerCapture?.(e.pointerId);
                const t = at(e);
                setDrag({ a: t, b: t });
              }
            : undefined
        }
        onPointerMove={drag ? (e) => setDrag({ a: drag.a, b: at(e) }) : undefined}
        onPointerUp={
          drag
            ? () => {
                const w = dragWindow(drag.a, drag.b);
                setDrag(null);
                onPick?.(w.to - w.from < 60_000 ? { from: w.from - 120_000, to: w.from + 180_000 } : w);
              }
            : undefined
        }
        onPointerCancel={() => setDrag(null)}
      >
        {gaps.map((g, i) => (
          <span key={`g${i}`} className="absolute inset-y-0" style={{ insetInlineStart: pct(g.left), width: pct(g.width), backgroundImage: HATCH }} />
        ))}
        {boxes.map((b, i) => (
          <span key={i} className="absolute inset-y-0.5 rounded-[2px] bg-accent/75" style={{ insetInlineStart: pct(b.left), width: pct(b.width), minWidth: 1 }} />
        ))}
        {clips.map((c) => (
          <span key={c.id} className="absolute inset-y-0 border-x border-fg/60" style={{ insetInlineStart: pct(fracAt(Date.parse(c.from), from, to)), width: pct(fracAt(Date.parse(c.to), from, to) - fracAt(Date.parse(c.from), from, to)), minWidth: 2 }} />
        ))}
        {sel && <span className="absolute inset-y-0 border-x-2 border-accent bg-accent/25" style={{ insetInlineStart: pct(fracAt(sel.from, from, to)), width: pct(fracAt(sel.to, from, to) - fracAt(sel.from, from, to)), minWidth: 2 }} />}
      </div>
    </div>
  );
}

function Marker({ box, tone }: { box: Box; tone: string }) {
  return <span className={`absolute inset-y-0 rounded-t-sm ${tone}`} style={{ insetInlineStart: pct(box.left), width: pct(box.width), minWidth: 4 }} />;
}

/** Time labels under the bands' common window. */
export function Axis({ from, to }: { from: number; to: number }) {
  const long = to - from > 2 * 86_400_000;
  const ticks = [0, 0.25, 0.5, 0.75, 1];
  return (
    <div aria-hidden className="relative h-4 text-xs text-fg-muted">
      {ticks.map((f) => (
        <span key={f} className="absolute top-0 whitespace-nowrap" style={{ insetInlineStart: pct(f), transform: f === 0 ? undefined : f === 1 ? "translateX(-100%)" : "translateX(-50%)" }}>
          {long ? fmt.day(timeAt(f, from, to)) : fmt.hour(timeAt(f, from, to))}
        </span>
      ))}
    </div>
  );
}
