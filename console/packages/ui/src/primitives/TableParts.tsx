import { clsx } from "clsx";
import { format } from "@openkaldera/i18n";
import { uiMessages } from "../messages";
import type { ReactNode } from "react";

/** Footer line under a table: the count and a note when there is more. */
export function TableFooter({ shown, total, noun }: { shown: number; total: number; noun: string }) {
  return (
    <div className="border-t border-line px-[var(--d-pad)] py-[var(--d-cell-y)] text-xs text-fg-muted tabular-nums">
      {format(uiMessages, "showing", { shown, total, noun })}
    </div>
  );
}

export function Table({ children, label }: { children: ReactNode; label: string }) {
  return (
    <div className="relative overflow-x-auto">
      <table aria-label={label} className="w-full border-collapse text-sm">
        {children}
      </table>
    </div>
  );
}

export function Th({ children, align = "left", width }: { children?: ReactNode; align?: "left" | "right"; width?: string }) {
  return (
    <th
      scope="col"
      style={width ? { width } : undefined}
      className={clsx(
        "border-b border-line bg-surface px-[var(--d-cell-x)] py-[var(--d-cell-y)] text-xs font-semibold text-fg-muted",
        align === "right" ? "text-end" : "text-start",
      )}
    >
      {children}
    </th>
  );
}

export function Td({
  children,
  align = "left",
  mono,
  className,
  colSpan,
  truncate,
}: {
  children?: ReactNode;
  align?: "left" | "right";
  mono?: boolean;
  className?: string;
  colSpan?: number;
  /** One line, cut with an ellipsis at `max-w-xs`; the full text is the tooltip. Pass the text as a string. */
  truncate?: boolean;
}) {
  return (
    <td
      colSpan={colSpan}
      title={truncate && typeof children === "string" ? children : undefined}
      className={clsx(
        "border-b border-line px-[var(--d-cell-x)] py-[var(--d-cell-y)] align-middle leading-[var(--d-leading)] text-fg tabular-nums",
        align === "right" && "text-end",
        mono && "font-mono text-xs",
        truncate && "max-w-xs truncate",
        className,
      )}
    >
      {children}
    </td>
  );
}
