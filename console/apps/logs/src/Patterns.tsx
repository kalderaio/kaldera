import { useMemo } from "react";
import { clsx } from "clsx";
import { formatNumber } from "@openkaldera/app-sdk";
import type { LogLine } from "@openkaldera/sdk";
import { Button } from "@openkaldera/ui";
import { groupPatterns, patternSearch } from "./analysis";
import { SeriesGlyph } from "./glyphs";
import { levelLabel, useLogsT } from "./text";

/** The loaded lines grouped by message shape, most frequent first; one picks a group to search for it. */
export function Patterns({ lines, onSearch, onOpen }: { lines: LogLine[]; onSearch: (q: string) => void; onOpen: (l: LogLine) => void }) {
  const t = useLogsT();
  const groups = useMemo(() => groupPatterns(lines), [lines]);
  const max = groups[0]?.count ?? 0;
  return (
    <div className="min-h-0 flex-1 overflow-auto">
      <table className="w-full border-collapse text-xs">
        <caption className="sr-only">{t("patternsCaption", { count: lines.length })}</caption>
        <thead className="sticky top-0 z-10 bg-surface-2 text-xs uppercase tracking-wide text-fg-muted">
          <tr>
            <th scope="col" className="w-28 px-[min(0.75rem,var(--d-pad))] py-1.5 text-end font-semibold">{t("colCount")}</th>
            <th scope="col" className="w-28 px-2 py-1.5 text-start font-semibold">{t("colLevel")}</th>
            <th scope="col" className="px-2 py-1.5 text-start font-semibold">{t("colPattern")}</th>
            <th scope="col" className="w-48 px-2 py-1.5 text-start font-semibold">{t("services")}</th>
            <th scope="col" className="w-40 px-2 py-1.5 text-end font-semibold"><span className="sr-only">{t("actions")}</span></th>
          </tr>
        </thead>
        <tbody>
          {groups.map((g) => {
            const q = patternSearch(g.pattern);
            return (
              <tr key={g.pattern} className={clsx("border-b border-line/50 border-s-2", g.worst === "error" ? "border-s-bad" : g.worst === "warn" ? "border-s-warn" : "border-s-transparent")}>
                <td className="relative px-[min(0.75rem,var(--d-pad))] py-1 text-end tabular-nums text-fg">
                  <span aria-hidden className="absolute inset-y-1 end-0 bg-accent/15" style={{ width: `${(100 * g.count) / Math.max(1, max)}%` }} />
                  <span className="relative">{formatNumber(g.count)}</span>
                </td>
                <td className="px-2 py-1">
                  <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                    <SeriesGlyph by="level" k={g.worst} size={10} />
                    {levelLabel(t, g.worst)}
                  </span>
                </td>
                <td className="max-w-0 px-2 py-1 font-mono text-fg">
                  <button type="button" onClick={() => onOpen(g.example)} className="block w-full truncate text-start hover:underline" title={g.example.message || g.example.raw}>
                    {g.pattern.split("<*>").flatMap((part, i) => (i === 0 ? [part] : [<span key={i} className="rounded bg-surface-2 px-0.5 text-fg-subtle">*</span>, part]))}
                  </button>
                </td>
                <td className="max-w-0 truncate px-2 py-1 font-mono text-fg-muted">{g.services.join(", ")}</td>
                <td className="px-2 py-1 text-end">
                  {q && (
                    <Button variant="link" onClick={() => onSearch(q)} aria-label={t("patternShow", { text: q })}>
                      {t("patternShowShort")}
                    </Button>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
