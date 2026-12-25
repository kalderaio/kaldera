/** Every layer bottom up, one compact rung each; a rung is a toggle that narrows the open incidents to its layer. */
import clsx from "clsx";
import { useT } from "@openkaldera/app-sdk";
import type { HealthReport } from "@openkaldera/sdk";
import { Container, StatusGlyph } from "@openkaldera/ui";
import { groupIncidents } from "../incidents/group";
import { streamHealthMessages } from "../messages";
import { ladder } from "../model";
import { layerName } from "../shared/labels";

export function FaultLadder({ report, layer, onLayer }: { report: HealthReport; layer: string | null; onLayer: (l: string | null) => void }) {
  const t = useT(streamHealthMessages);
  const rungs = ladder(report);
  const max = Math.max(1, ...rungs.map((r) => r.incidents.length));
  return (
    <Container title={t("ladder")} description={t("ladderDescription")}>
      <ol className="flex flex-col-reverse gap-1.5">
        {rungs.map((rung) => {
          const bad = rung.incidents.length > 0;
          const on = layer === rung.layer;
          const causes = bad ? groupIncidents(rung.incidents) : [];
          return (
            <li key={rung.layer}>
              <button
                type="button"
                disabled={!bad}
                aria-pressed={bad ? on : undefined}
                onClick={() => onLayer(on ? null : rung.layer)}
                title={bad ? t(on ? "ladderShowAll" : "ladderFilter", { layer: layerName(rung.layer) }) : undefined}
                className={clsx(
                  "w-full rounded-lg border px-[min(0.75rem,var(--d-pad))] py-2 text-start transition-colors focus-visible:outline-2 focus-visible:outline-accent",
                  !bad && "cursor-default border-line",
                  bad && !on && "border-bad/40 bg-bad-soft hover:border-bad",
                  on && "border-bad bg-bad-soft ring-2 ring-bad/40",
                )}
              >
                <span className="flex items-center gap-2">
                  <StatusGlyph status={rung.status} />
                  <span className="min-w-0 flex-1 truncate font-semibold text-fg">{layerName(rung.layer)}</span>
                  {bad ? (
                    <span className="flex items-center gap-2">
                      <span aria-hidden className="hidden h-1.5 w-16 overflow-hidden rounded-full bg-surface-2 sm:block">
                        <span className="block h-full rounded-full bg-bad" style={{ width: `${(rung.incidents.length / max) * 100}%` }} />
                      </span>
                      <span className="min-w-6 rounded-full bg-bad px-1.5 text-center text-xs font-bold leading-5 text-white">{rung.incidents.length}</span>
                    </span>
                  ) : (
                    <span className="text-xs text-fg-muted">{t("rungOk")}</span>
                  )}
                </span>
                {causes.length > 0 && (
                  <span className="mt-1 block space-y-0.5 ps-5">
                    {causes.slice(0, 2).map((c) => (
                      <span key={c.key} className="block truncate text-xs text-bad" title={c.reason}>
                        {t("causeLine", { count: c.incidents.length, reason: c.reason })}
                      </span>
                    ))}
                    {causes.length > 2 && <span className="block text-xs text-fg-muted">{t("moreCauses", { count: causes.length - 2 })}</span>}
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ol>
    </Container>
  );
}
