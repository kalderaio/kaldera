/** Stations × channels, three marks per stream (gateway, ingest, archive) and its worst QC flag in the corner. */
import { useMemo } from "react";
import { useT } from "@openkaldera/app-sdk";
import { parseSid, type HealthReport, type QcReport } from "@openkaldera/sdk";
import { FlagMark, shortDuration, StatusLegend, StatusMatrix, type Freshness } from "@openkaldera/ui";
import { streamHealthMessages } from "../messages";
import { flagNote, hopParts, matrixOf, streamFlags, streamStatus, type HopPart } from "../model";
import { kindName, LEGEND, SEV_KEY, type Translate } from "../shared/labels";

export function hopWord(t: Translate, p: HopPart): string {
  return p.age === null ? t("hopNone") : t("hopAge", { time: shortDuration(p.age) });
}

export function StreamMatrix({ report, qc, at, onSelect }: { report: HealthReport; qc?: QcReport; at: number; onSelect: (sid: string) => void }) {
  const t = useT(streamHealthMessages);
  const m = useMemo(() => matrixOf(report), [report]);
  return (
    <div className="flex flex-col gap-[var(--d-gap-s)]">
      <div className="flex flex-wrap items-center justify-between gap-[var(--d-gap-s)]">
        <StatusLegend label={t("matrix")} items={(["ok", "late", "stopped", "unknown"] as Freshness[]).map((s) => ({ status: s, text: t(LEGEND[s]) }))} />
        <span className="text-xs text-fg-muted">{t("hopOrder")}</span>
      </div>
      <ul aria-label={t("flagLegend")} className="flex flex-wrap items-center gap-x-[var(--d-gap)] gap-y-1 text-xs text-fg-muted">
        {(["fault", "warning", "info"] as const).map((sev) => (
          <li key={sev} className="flex items-center gap-1.5">
            <FlagMark severity={sev} size={9} />
            {t(sev === "fault" ? "flagLegendFault" : sev === "warning" ? "flagLegendWarning" : "flagLegendInfo")}
          </li>
        ))}
      </ul>
      <StatusMatrix
        label={t("matrix")}
        rowHeader={t("station")}
        rows={m.rows.map((r) => ({ key: r.key, label: r.station, sublabel: r.network }))}
        columns={m.columns.map((c) => ({ key: c, label: c }))}
        emptyLabel={(row, column) => t("cellEmpty", { row, column })}
        cell={(row, col) => {
          const s = m.cells.get(`${row}|${col}`);
          if (!s) return null;
          const parts = hopParts(s, at);
          const [g, i, a] = parts.map((p) => hopWord(t, p)) as [string, string, string];
          const flags = streamFlags(s, qc);
          const words = flags.map((f) => t("flagWords", { severity: t(SEV_KEY[f.severity as keyof typeof SEV_KEY] ?? "sevInfo"), kind: kindName(t, f.kind) })).join(", ");
          return {
            parts: parts.map((p) => ({ key: p.hop, status: p.status })),
            note: flagNote(flags),
            label: t("cellLabel", { code: parseSid(s.sid)?.code ?? s.sid, state: t(LEGEND[streamStatus(s, at)]), g, i, a }) + (words ? `. ${t("cellFlags", { flags: words })}` : ""),
            detail: t("cellDetail", { sid: s.sid, g, i, a }) + (words ? ` · ${words}` : ""),
            onActivate: () => onSelect(s.sid),
          };
        }}
      />
    </div>
  );
}
