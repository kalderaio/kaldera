import { ArrowRight, CircleX, PauseCircle, TriangleAlert } from "lucide-react";
import { useT } from "@openkaldera/app-sdk";
import { Container, TextLink } from "@openkaldera/ui";
import { flowProblems, siteLabel } from "@openkaldera/registry";
import { networkMessages } from "../messages";
import { probeText } from "../probeText";
import type { NetworkData } from "../shared/data";

const SHOWN = 5;
const LOOK = {
  down: { icon: CircleX, tone: "text-bad", title: "flowDown" },
  silent: { icon: PauseCircle, tone: "text-warn", title: "flowSilent" },
  weak: { icon: TriangleAlert, tone: "text-warn", title: "flowWeak" },
} as const;

/** Links whose data does not flow as it should: what is wrong, which stations it stops, and what to check. */
export function FlowPanel({ doc, flows, probes, now }: NetworkData) {
  const t = useT(networkMessages);
  const known = [...flows.values()].filter((f) => f.flow !== null);
  const moving = known.filter((f) => f.flow === "flowing" || f.flow === "weak").length;
  const problems = flowProblems(flows);
  const place = (id: string) => {
    const s = doc.sites.find((x) => x.id === id);
    return s ? siteLabel(s) : id;
  };
  return (
    <Container title={t("flowTitle")} description={<span role="status">{known.length === 0 ? t("flowUnknown") : t("flowSummary", { moving, known: known.length })}</span>} flush={problems.length > 0}>
      {problems.length === 0 ? (
        <p className="text-sm text-fg-muted">{known.length === 0 ? t("flowUnknownHint") : t("flowAllWell")}</p>
      ) : (
        <ul className="divide-y divide-line">
          {problems.slice(0, SHOWN).map(({ id, state }) => {
            const link = doc.links.find((l) => l.id === id)!;
            const look = LOOK[state.flow as keyof typeof LOOK];
            const probe = probes.get(id);
            const hint =
              state.reason === "linkDown" ? t("flowHintDown", { place: place(link.from_site_id) })
              : state.reason === "noData" ? t(probe?.status === "ok" ? "flowHintNoData" : "flowHintNoProbe")
              : t(state.reason === "loss" ? "flowHintLoss" : "flowHintProbeOnly");
            return (
              <li key={id} className="flex gap-3 px-[var(--d-pad)] py-3 text-sm">
                <look.icon aria-hidden className={`mt-0.5 size-4 shrink-0 ${look.tone}`} />
                <div className="min-w-0">
                  <TextLink to={`/network/links?q=${encodeURIComponent(id)}`}>
                    <span className="inline-flex flex-wrap items-center gap-1.5">
                      {place(link.from_site_id)}
                      <ArrowRight aria-label={t("towards")} className="size-3.5" />
                      {place(link.to_site_id)}
                    </span>
                  </TextLink>
                  <p className={`font-medium ${look.tone}`}>{t(look.title)}</p>
                  {probe && <p className="text-xs text-fg-muted">{t("flowProbe", { state: probeText(probe, now) ?? "" })}</p>}
                  {state.missing.length > 0 && <p className="text-fg">{t("flowMissing", { stations: state.missing.join(", ") })}</p>}
                  <p className="text-fg-muted">{hint}</p>
                </div>
              </li>
            );
          })}
          {problems.length > SHOWN && (
            <li className="px-[var(--d-pad)] py-3 text-sm">
              <TextLink to="/network/links">{t("flowMore", { count: problems.length - SHOWN })}</TextLink>
            </li>
          )}
        </ul>
      )}
    </Container>
  );
}
