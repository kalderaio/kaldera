import { useMemo, type KeyboardEvent } from "react";
import { format } from "@openkaldera/i18n";
import { uiMessages } from "../messages";
import type { Tone } from "../primitives";

export type PlanRoom = { id: string; name: string; kind: string; x: number; y: number; w: number; d: number };
export type PlanAsset = { id: string; label: string; roomId: string; x: number; y: number; tone: Tone; state: string };

const W = 960;
const H = 520;
const PAD = 56;

/**
 * Plan view of an observatory floor, in metres. North is up. Rooms are rectangles at their placement;
 * assets are markers at their position within a room. Keyboard users move through rooms and assets by Tab.
 */
export function FloorPlan({
  rooms,
  assets,
  selectedRoomId,
  onSelectRoom,
}: {
  rooms: PlanRoom[];
  assets: PlanAsset[];
  selectedRoomId?: string | null;
  onSelectRoom?: (id: string) => void;
}) {
  const plan = useMemo(() => {
    const maxX = Math.max(1, ...rooms.map((r) => r.x + r.w));
    const maxY = Math.max(1, ...rooms.map((r) => r.y + r.d));
    const scale = Math.min((W - PAD * 2) / maxX, (H - PAD * 2) / maxY);
    const ox = (W - maxX * scale) / 2;
    const oy = (H - maxY * scale) / 2;
    // Plan y grows northwards, screen y grows downwards.
    const sx = (m: number) => ox + m * scale;
    const sy = (m: number) => oy + (maxY - m) * scale;
    return { scale, sx, sy };
  }, [rooms]);

  const roomOf = (id: string) => rooms.find((r) => r.id === id);
  const keyDown = (id: string) => (e: KeyboardEvent<SVGGElement>) => {
    if ((e.key === "Enter" || e.key === " ") && onSelectRoom) {
      e.preventDefault();
      onSelectRoom(id);
    }
  };

  const summary = format(uiMessages, "floorSummary", { rooms: rooms.length, assets: assets.length, attention: assets.filter((a) => a.tone !== "ok").length });

  return (
    <figure>
      <svg role={onSelectRoom ? "group" : "img"} aria-label={format(uiMessages, "floorPlan", { summary })} viewBox={`0 0 ${W} ${H}`} className="block h-auto w-full rounded-md bg-surface-2">
        {rooms.map((r) => {
          const selected = selectedRoomId === r.id;
          const x = plan.sx(r.x);
          const y = plan.sy(r.y + r.d);
          const w = r.w * plan.scale;
          const h = r.d * plan.scale;
          return (
            <g
              key={r.id}
              role={onSelectRoom ? "button" : "group"}
              tabIndex={onSelectRoom ? 0 : undefined}
              aria-label={format(uiMessages, "roomLabel", { name: r.name, w: r.w, d: r.d, assets: assets.filter((a) => a.roomId === r.id).length })}
              aria-pressed={onSelectRoom ? selected : undefined}
              onClick={onSelectRoom ? () => onSelectRoom(r.id) : undefined}
              onKeyDown={onSelectRoom ? keyDown(r.id) : undefined}
              className={onSelectRoom ? "cursor-pointer" : undefined}
            >
              <rect
                x={x}
                y={y}
                width={w}
                height={h}
                rx={4}
                className={selected ? "fill-accent-soft stroke-accent" : "fill-surface stroke-fg-muted"}
                strokeWidth={selected ? 3 : 2}
              />
              <text x={x + 12} y={y + 22} className="fill-fg text-[14px] font-semibold">
                {r.name}
              </text>
              <text x={x + 12} y={y + 40} className="fill-fg-muted text-[12px] tabular-nums">
                {format(uiMessages, "roomSize", { w: r.w, d: r.d, kind: r.kind })}
              </text>
            </g>
          );
        })}
        {assets.map((a) => {
          const room = roomOf(a.roomId);
          if (!room) return null;
          const cx = plan.sx(room.x + a.x);
          const cy = plan.sy(room.y + a.y);
          return (
            <g key={a.id} transform={`translate(${cx} ${cy})`} role="img" aria-label={`${a.label}, ${a.state}`}>
              <rect x={-9} y={-9} width={18} height={18} rx={3} className={`${toneFill(a.tone)} stroke-surface`} strokeWidth={2} />
              <title>{`${a.label}: ${a.state}`}</title>
            </g>
          );
        })}
      </svg>
      <figcaption className="mt-3 flex flex-wrap gap-4 text-sm text-fg-muted">
        <span className="flex items-center gap-2"><span className="size-3 rounded-sm bg-ok" aria-hidden />{format(uiMessages, "installed")}</span>
        <span className="flex items-center gap-2"><span className="size-3 rounded-sm bg-info" aria-hidden />{format(uiMessages, "inStock")}</span>
        <span className="flex items-center gap-2"><span className="size-3 rounded-sm bg-bad" aria-hidden />{format(uiMessages, "inRepair")}</span>
        <span className="ms-auto">{summary}</span>
      </figcaption>
    </figure>
  );
}

function toneFill(t: Tone): string {
  return { ok: "fill-ok", warn: "fill-warn", bad: "fill-bad", info: "fill-info", neutral: "fill-fg-subtle" }[t];
}
