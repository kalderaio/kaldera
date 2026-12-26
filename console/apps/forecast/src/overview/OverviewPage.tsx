import { Link } from "react-router";
import { EmptyState, ErrorState, Loading } from "@openkaldera/ui";
import { useCriteriaInputs, useCriteriaState, useDvv, useFits } from "../api/client";
import type { StoredFit, Volcano } from "../api/schemas";
import { DecisionNotice, FcPage, num, Panel, RULES_READ, short, shortInZone, useFcPermissions, useFT, useVolcano, when } from "../shared/frame";
import { RuleTile } from "../visual/RuleTile";
import { DvvSpark } from "../visual/DvvSpark";
import { WindowBar } from "../visual/WindowBar";
import { kindText } from "../shared/text";

const link = "text-link hover:underline";

export function OverviewPage() {
  const t = useFT();
  const { volcano } = useVolcano();
  return (
    <FcPage title={t("overviewTitle")} description={volcano ? t("overviewDescription", { volcano: volcano.display_name }) : undefined}>
      {volcano && (
        <div className="flex flex-col gap-[var(--d-gap-s)]">
          <DecisionNotice />
          <div className="grid gap-[var(--d-gap-s)] xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
            <RulesNow volcano={volcano} />
            <div className="flex min-w-0 flex-col gap-[var(--d-gap-s)]">
              <LatestFit volcano={volcano} />
              <DvvNow volcano={volcano} />
            </div>
          </div>
        </div>
      )}
    </FcPage>
  );
}

function RulesNow({ volcano }: { volcano: Volcano }) {
  const t = useFT();
  const perms = useFcPermissions();
  const canRead = perms.can(RULES_READ);
  const st = useCriteriaState(canRead ? volcano.id : null);
  const inputs = useCriteriaInputs(canRead ? volcano.id : null);
  const unitOf = (kind: string) => inputs.data?.kinds.find((k) => k.kind === kind)?.unit ?? "";
  const rules = st.data?.rules ?? [];
  const firing = rules.filter((r) => r.firing).length;
  const body = !canRead ? (
    <p className="text-sm text-fg-muted">{perms.pending ? t("loading") : t("rulesNoAccess")}</p>
  ) : st.error ? (
    <ErrorState error={st.error} onRetry={() => void st.refetch()} />
  ) : !st.data ? (
    <Loading label={t("loading")} />
  ) : rules.length === 0 ? (
    <EmptyState title={t("noRulesTitle")} description={t("noRulesBody")} headingLevel={3} action={<Link to={`/forecast/rules?volcano=${volcano.id}`} className={link}>{t("openRules")}</Link>} />
  ) : (
    <ul aria-label={t("rulesListLabel", { n: rules.length })} className="grid gap-2 [grid-template-columns:repeat(auto-fill,minmax(min(100%,22rem),1fr))]">
      {rules.map((r) => (
        <li key={r.rule.id} className="min-w-0">
          <RuleTile rule={r.rule} states={r.conditions} firing={r.firing} incomplete={r.incomplete} lastFiredAt={r.last_fired_at} unitOf={unitOf} />
        </li>
      ))}
    </ul>
  );
  return (
    <Panel
      id="fc-rules-now"
      title={t("rulesNowTitle")}
      actions={
        <span className="flex items-center gap-[var(--d-gap-s)] text-xs text-fg-muted">
          {st.data && <span>{t("rulesNowSummary", { firing, n: rules.length, at: shortInZone(st.data.at) })}</span>}
          <Link to={`/forecast/rules?volcano=${volcano.id}`} className={link}>
            {t("editRules")}
          </Link>
        </span>
      }
    >
      {body}
    </Panel>
  );
}

function LatestFit({ volcano }: { volcano: Volcano }) {
  const t = useFT();
  const q = useFits(volcano.id);
  const f: StoredFit | undefined = q.data?.[0];
  return (
    <Panel id="fc-latest-fit" title={t("latestFitTitle")} actions={<Link to={`/forecast/ffm?volcano=${volcano.id}`} className={link}>{t("openFfm")}</Link>}>
      {q.error ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : !q.data ? (
        <Loading label={t("loading")} />
      ) : !f ? (
        <p className="text-sm text-fg-muted">{t("noFits")}</p>
      ) : (
        <div className="flex flex-col gap-2">
          <p className="text-sm">
            <Link to={`/forecast/ffm?volcano=${volcano.id}&fit=${f.id}`} className="font-medium text-link hover:underline">
              {f.label}
            </Link>
            <span className="text-fg-muted"> · {kindText(t, f.input.kind)}{f.input.station ? ` ${f.input.station}` : ""} · {when(f.created_at)}</span>
          </p>
          {Object.values(f.result.fits).map((fit) => (
            <div key={fit.method} className="flex flex-col gap-1">
              <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs">
                <span className="font-medium text-fg">{t(fit.method === "mle" ? "method_mle" : "method_linear")}</span>
                <span className="text-fg-muted">
                  {fit.ok ? t("tfAt", { when: short(fit.tf) }) : fit.reason || t("fitNotOk")}
                  {fit.ok && f.result.skill[fit.method]?.coverage !== null && f.result.skill[fit.method]?.coverage !== undefined ? ` · ${t("coverageShort", { pct: num((f.result.skill[fit.method]!.coverage ?? 0) * 100) })}` : ""}
                </span>
              </div>
              {fit.ok && <WindowBar from={f.params.end ?? f.created_at} tf={fit.tf} lo={fit.lo} hi={fit.hi} label={t("windowLabel", { method: fit.method, lo: short(fit.lo), hi: fit.hi ? short(fit.hi) : t("openEnded"), tf: short(fit.tf) })} />}
            </div>
          ))}
          <p className="text-xs text-fg-muted">{t("fitsCount", { n: volcano.fits })}</p>
        </div>
      )}
    </Panel>
  );
}

function DvvNow({ volcano }: { volcano: Volcano }) {
  const t = useFT();
  const on = volcano.noise.enabled;
  const q = useDvv(on ? volcano.id : null);
  return (
    <Panel id="fc-dvv-now" title={t("dvvNowTitle")} actions={<Link to={`/forecast/dvv?volcano=${volcano.id}`} className={link}>{t("openDvv")}</Link>}>
      {!on ? (
        <p className="text-sm text-fg-muted">
          {t("noiseOff")}{" "}
          <Link to="/settings/volcanoes?section=noise" className={link}>
            {t("openVolcanoSettings")}
          </Link>
        </p>
      ) : q.error ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : !q.data ? (
        <Loading label={t("loading")} />
      ) : q.data.t.length === 0 ? (
        <p className="text-sm text-fg-muted">{t("dvvNoData")}</p>
      ) : (
        <DvvSpark s={q.data} />
      )}
    </Panel>
  );
}
