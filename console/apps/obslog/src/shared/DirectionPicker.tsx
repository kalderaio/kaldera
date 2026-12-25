/** A compass as a 3 × 3 grid of radio buttons; the middle is "vertical" when allowed. */
import { useId } from "react";
import { clsx } from "clsx";
import type { Direction } from "../api/schemas";
import { useOT } from "../text";

const GRID: (Direction | "vertical" | null)[] = ["NW", "N", "NE", "W", "vertical", "E", "SW", "S", "SE"];

export function DirectionPicker<T extends string>({ legend, value, onChange, allowVertical = false, size = "md" }: { legend: string; value: T | ""; onChange: (v: T) => void; allowVertical?: boolean; size?: "sm" | "md" }) {
  const t = useOT();
  const name = useId();
  return (
    <fieldset>
      <legend className="mb-1.5 text-sm font-semibold text-fg">{legend}</legend>
      <div className={clsx("grid grid-cols-3 gap-1.5", size === "sm" ? "w-40" : "w-48")}>
        {GRID.map((d, i) => {
          const usable = d !== null && (d !== "vertical" || allowVertical);
          if (!usable) return <span key={i} aria-hidden className="flex min-h-11 items-center justify-center text-xs text-fg-subtle">{d === "vertical" ? "·" : ""}</span>;
          const checked = value === d;
          return (
            <label key={d} className="relative">
              <input type="radio" name={name} value={d!} checked={checked} onChange={() => onChange(d as T)} className="peer sr-only" aria-label={d === "vertical" ? t("drift_vertical") : t(`dir${d as Direction}`)} />
              <span
                aria-hidden
                className={clsx(
                  "flex min-h-11 cursor-pointer items-center justify-center rounded-lg border text-sm font-semibold peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-accent",
                  checked ? "border-accent bg-accent-soft text-fg" : "border-line bg-surface text-fg hover:bg-surface-2",
                )}
              >
                {d === "vertical" ? "↑" : d}
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}
