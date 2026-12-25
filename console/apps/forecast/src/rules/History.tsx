import { useState } from "react";
import { RotateCcw } from "lucide-react";
import { useNotify } from "@openkaldera/app-sdk";
import { ConfirmDialog, ErrorState, IconButton, Loading } from "@openkaldera/ui";
import { useCriteriaHistory, useRollbackCriteria } from "../api/client";
import type { CriteriaEntry } from "../api/schemas";
import { short, useFT } from "../shared/frame";

/** The volcano's versions, newest first, with who, when and why; a reviewer can write an earlier one again. */
export function History({ volcano, current, canWrite, dirty }: { volcano: string; current: number; canWrite: boolean; dirty: boolean }) {
  const t = useFT();
  const notify = useNotify();
  const q = useCriteriaHistory(volcano);
  const rb = useRollbackCriteria();
  const [to, setTo] = useState<CriteriaEntry | null>(null);
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (!q.data) return <Loading label={t("loading")} />;
  if (q.data.length === 0) return <p className="text-sm text-fg-muted">{t("historyEmpty")}</p>;
  return (
    <>
      <ol className="flex max-h-80 flex-col overflow-y-auto" aria-label={t("historyLabel", { n: q.data.length })}>
        {q.data.map((v) => (
          <li key={v.version} className="flex items-start gap-2 border-t border-line py-1.5 text-xs first:border-t-0">
            <span className={`shrink-0 rounded px-1.5 py-0.5 font-mono ${v.version === current ? "bg-accent-soft text-fg" : "bg-surface-2 text-fg-muted"}`}>v{v.version}</span>
            <span className="min-w-0 flex-1">
              <span className="block text-fg">{v.doc ? t("historyRules", { n: v.doc.rules.length }) : t("historyRemoved")}</span>
              <span className="block text-fg-muted">
                {v.updated_by} · {short(v.updated_at)}
              </span>
              {v.note && <span className="block italic text-fg-muted">“{v.note}”</span>}
            </span>
            {canWrite && v.version !== current && v.doc && (
              <IconButton label={t("rollbackTo", { v: v.version })} icon={RotateCcw} onClick={() => setTo(v)} disabled={dirty} disabledReason={dirty ? t("rollbackDirty") : undefined} />
            )}
          </li>
        ))}
      </ol>
      <ConfirmDialog
        open={!!to}
        tone="primary"
        title={t("rollbackTitle", { v: to?.version ?? 0 })}
        description={t("rollbackBody", { v: to?.version ?? 0, next: current + 1 })}
        confirmLabel={t("rollback")}
        busy={rb.isPending}
        error={rb.error}
        onCancel={() => {
          setTo(null);
          rb.reset();
        }}
        onConfirm={() =>
          to &&
          rb.mutate(
            { volcano, to: to.version, version: current },
            {
              onSuccess: (e) => {
                notify({ type: "success", header: t("rolledBack", { v: to.version, next: e.version }) });
                setTo(null);
              },
            },
          )
        }
      />
    </>
  );
}
