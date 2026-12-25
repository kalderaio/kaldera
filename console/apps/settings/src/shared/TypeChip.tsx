import clsx from "clsx";
import { labelColor } from "./contrast";

/** A type as the catalogue shows it: its code on its colour, with the label colour that reads best. */
export function TypeChip({ code, color, title, muted, size = "sm" }: { code: string; color: string; title?: string; muted?: boolean; size?: "sm" | "md" }) {
  return (
    <span
      title={title}
      className={clsx("inline-flex items-center rounded-full font-bold", size === "md" ? "h-7 px-3 text-sm" : "h-5 px-2 text-xs", muted && "opacity-50")}
      style={{ backgroundColor: color, color: labelColor(color) }}
    >
      {code}
    </span>
  );
}
