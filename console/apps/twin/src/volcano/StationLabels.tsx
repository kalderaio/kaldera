import { placeLabels } from "@openkaldera/ui";

/** The stations' codes, moved clear of each other; one with no room is left to the tooltip on its mark. */
export function StationLabels({ at, box, scale }: { at: { code: string; x: number; y: number }[]; box: { x: number; y: number; w: number; h: number }; scale: number }) {
  const placed = placeLabels(at.map((s) => ({ id: s.code, x: s.x - box.x, y: s.y - box.y, text: s.code })), box.w, box.h, { scale, marker: 8 });
  return at.map((s) => {
    const l = placed.get(s.code);
    if (!l) return null;
    const x = l.x + box.x;
    const y = l.y + box.y;
    return (
      <g key={s.code}>
        {l.leader && <line x1={s.x} y1={s.y} x2={x} y2={y - 4 * scale} stroke="var(--c-fg-subtle)" />}
        <text x={x} y={y} textAnchor={l.anchor} className="fill-fg text-[length:var(--vt-fs,12px)] font-medium" paintOrder="stroke" stroke="var(--c-surface)" strokeWidth={3 * scale}>{s.code}</text>
      </g>
    );
  });
}
