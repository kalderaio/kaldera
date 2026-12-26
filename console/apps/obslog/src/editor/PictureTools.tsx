import { useRef, useState, type ReactNode } from "react";
import { ImagePlus } from "lucide-react";
import { PictureButton } from "../document/PictureButton";

export const EmptyPicture = ({ template, label, note, onPicture }: { template: boolean; label: string; note: string; onPicture: (id: string) => void }) => (
  <div className="flex h-36 flex-col items-center justify-center gap-2 rounded-sm border border-dashed border-control bg-surface-2 text-sm text-fg-muted">
    {template ? <><ImagePlus aria-hidden className="size-6" />{note}</> : <PictureButton label={label} onPicture={onPicture} />}
  </div>
);

/** A picture with a handle at its corner that sets its width. */
export function Resizer({ label, width, onWidth, children }: { label: string; width: number; onWidth: (w: number) => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [live, setLive] = useState<number | null>(null);
  const shown = live ?? width;
  const start = (e: React.PointerEvent<HTMLButtonElement>) => {
    const img = box.current?.querySelector("img");
    const page = box.current?.closest("figure")?.getBoundingClientRect().width;
    if (!img || !page) return;
    e.preventDefault();
    const from = e.clientX;
    const was = img.getBoundingClientRect().width;
    let to = shown;
    const move = (m: PointerEvent) => {
      to = Math.round(Math.min(100, Math.max(10, ((was + 2 * (m.clientX - from)) / page) * 100)));
      setLive(to);
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      setLive(null);
      if (to) onWidth(to);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };
  return (
    <div ref={box} className="group/pic relative mx-auto w-fit max-w-full" style={shown ? { width: `${shown}%` } : undefined}>
      <div className={shown ? "[&>img]:w-full!" : ""}>{children}</div>
      <button
        type="button"
        data-resize
        aria-label={label}
        title={label}
        onPointerDown={start}
        onKeyDown={(e) => {
          const by = { ArrowRight: 5, ArrowUp: 5, ArrowLeft: -5, ArrowDown: -5 }[e.key];
          if (!by) return;
          e.preventDefault();
          onWidth(Math.min(100, Math.max(10, (width || 60) + by)));
        }}
        className="absolute -bottom-1.5 -end-1.5 size-4 cursor-nwse-resize rounded-full border-2 border-white bg-accent opacity-0 shadow-card focus-visible:opacity-100 group-hover/pic:opacity-100"
      />
    </div>
  );
}
