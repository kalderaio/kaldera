import { useState } from "react";
import { clampSplit } from "../shared/util";

/**
 * The divider between the helicorder and the seismogram. Dragging shows a guide and commits on release, so the
 * charts resize (and the helicorder re-buckets) once, not on every pointer move. Arrow keys move it by 2%.
 */
export function Splitter({ pct, container, label, onCommit }: { pct: number; container: React.RefObject<HTMLDivElement | null>; label: string; onCommit: (pct: number) => void }) {
  const [drag, setDrag] = useState<number | null>(null);
  const toPct = (clientX: number) => {
    const r = container.current?.getBoundingClientRect();
    return r && r.width > 0 ? clampSplit(((clientX - r.left) / r.width) * 100) : pct;
  };
  return (
    <>
      <div
        role="separator"
        aria-orientation="vertical"
        aria-label={label}
        aria-valuemin={20}
        aria-valuemax={70}
        aria-valuenow={Math.round(pct)}
        tabIndex={0}
        className="group relative hidden cursor-col-resize touch-none items-stretch justify-center bg-canvas outline-none focus-visible:bg-accent-soft lg:flex"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          setDrag(toPct(e.clientX));
        }}
        onPointerMove={(e) => {
          if (drag !== null) setDrag(toPct(e.clientX));
        }}
        onPointerUp={(e) => {
          if (drag === null) return;
          e.currentTarget.releasePointerCapture(e.pointerId);
          onCommit(toPct(e.clientX));
          setDrag(null);
        }}
        onPointerCancel={() => setDrag(null)}
        onDoubleClick={() => onCommit(36)}
        onKeyDown={(e) => {
          const step = e.shiftKey ? 10 : 2;
          if (e.key === "ArrowLeft") onCommit(clampSplit(pct - step));
          else if (e.key === "ArrowRight") onCommit(clampSplit(pct + step));
          else if (e.key === "Home") onCommit(20);
          else if (e.key === "End") onCommit(70);
          else return;
          e.preventDefault();
        }}
      >
        <span aria-hidden className="my-auto h-10 w-1 rounded-full bg-line group-hover:bg-control group-focus-visible:bg-accent" />
      </div>
      {drag !== null && (
        <div aria-hidden className="pointer-events-none absolute inset-y-0 z-10 w-0.5 bg-accent" style={{ left: `calc(${drag}% - 1px)` }} />
      )}
    </>
  );
}
