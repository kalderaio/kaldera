import { useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import { clsx } from "clsx";
import { Check, Play, X } from "lucide-react";
import { useNotify } from "@openkaldera/app-sdk";
import { Badge, Button, Checkbox, EmptyState, ErrorState, Field, Input, Loading, Textarea } from "@openkaldera/ui";
import { CALIBRATE, SETTINGS_UPDATE, useCalibration, useCalibrations, useHypocenters, useReview, useRunCalibration, type Calibration, type Volcano } from "./api";
import { AslPage, num, Panel, useAslPermissions, when } from "./frame";
import { useAT } from "./messages";

const DAYS = [7, 30, 90] as const;
const STATUS_TONE = { queued: "neutral", running: "info", done: "ok", failed: "bad" } as const;
const REVIEW_TONE = { pending: "warn", accepted: "ok", rejected: "neutral" } as const;

export function CalibrationPage() {
  const t = useAT();
  return (
    <AslPage title={t("calTitle")} description={t("calDescription")}>
      {(v) => <Calibrations key={v.id} volcano={v} />}
    </AslPage>
  );
}

function Calibrations({ volcano }: { volcano: Volcano }) {
  const t = useAT();
  const [params, setParams] = useSearchParams();
  const list = useCalibrations(volcano.id);
  const chosen = params.get("cal") ?? list.data?.[0]?.id ?? null;
  const choose = (id: string) => {
    const p = new URLSearchParams(params);
    p.set("cal", id);
    setParams(p, { replace: true });
  };
  return (
    <div className="grid gap-[var(--d-gap-s)] xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
      <div className="grid min-w-0 content-start gap-[var(--d-gap-s)]">
        <NewCalibration volcano={volcano} onQueued={choose} />
        <Panel id="cal-list" title={t("calListTitle")}>
          {list.error ? (
            <ErrorState error={list.error} onRetry={() => list.refetch()} />
          ) : !list.data ? (
            <Loading label={t("loading")} />
          ) : list.data.length === 0 ? (
            <p className="text-sm text-fg-muted">{t("calNone")}</p>
          ) : (
            <ul className="grid max-h-80 gap-1 overflow-y-auto">
              {list.data.map((c) => (
                <li key={c.id}>
                  <button
                    type="button"
                    aria-current={c.id === chosen ? "true" : undefined}
                    onClick={() => choose(c.id)}
                    className={clsx("flex w-full flex-wrap items-center gap-2 rounded-lg border px-2.5 py-1.5 text-start text-sm", c.id === chosen ? "border-accent bg-accent-soft" : "border-line hover:bg-surface-2")}
                  >
                    <span className="font-medium text-fg">{when(c.created_at)}</span>
                    <span className="text-fg-muted">{t("calEvents", { n: c.events })}</span>
                    <span className="ms-auto flex gap-1">
                      <Badge tone={STATUS_TONE[c.status]}>{t(`status_${c.status}`)}</Badge>
                      {c.status === "done" && <Badge tone={REVIEW_TONE[c.review]}>{t(`review_${c.review}`)}</Badge>}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>
      {chosen ? <Review id={chosen} volcano={volcano} /> : <Panel id="cal-review" title={t("calReviewTitle")}><p className="text-sm text-fg-muted">{t("calNone")}</p></Panel>}
    </div>
  );
}

function NewCalibration({ volcano, onQueued }: { volcano: Volcano; onQueued: (id: string) => void }) {
  const t = useAT();
  const notify = useNotify();
  const perms = useAslPermissions();
  const [days, setDays] = useState<(typeof DAYS)[number]>(30);
  const [now] = useState(() => Math.floor(Date.now() / 60_000) * 60_000);
  const iso = (ms: number) => new Date(ms).toISOString().replace(".000Z", "Z");
  const hypo = useHypocenters(volcano.id, iso(now - days * 86400_000), iso(now));
  const rows = useMemo(() => [...(hypo.data ?? [])].sort((a, b) => b.time.localeCompare(a.time)), [hypo.data]);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [p, setP] = useState({ lapse_factor: "2", min_lapse_s: "10", window_s: "5" });
  const run = useRunCalibration();
  const can = perms.can(CALIBRATE);
  const values = { lapse_factor: Number(p.lapse_factor), min_lapse_s: Number(p.min_lapse_s), window_s: Number(p.window_s) };
  const bad = {
    lapse_factor: !(values.lapse_factor >= 1.5 && values.lapse_factor <= 10),
    min_lapse_s: !(values.min_lapse_s >= 0 && values.min_lapse_s <= 120),
    window_s: !(values.window_s >= 1 && values.window_s <= 60),
  };
  const ready = can && picked.size >= 2 && picked.size <= 200 && !bad.lapse_factor && !bad.min_lapse_s && !bad.window_s;
  const toggle = (id: string, on: boolean) => {
    const next = new Set(picked);
    if (on) next.add(id);
    else next.delete(id);
    setPicked(next);
  };
  const submit = () =>
    run.mutate(
      { volcano: volcano.id, events: [...picked], ...values },
      {
        onSuccess: (c) => {
          notify({ type: "success", header: t("calQueued") });
          setPicked(new Set());
          onQueued(c.id);
        },
      },
    );
  const reason = !can ? perms.reason(CALIBRATE) : picked.size < 2 ? t("calPickTwo") : undefined;
  return (
    <Panel
      id="cal-new"
      title={t("calNewTitle")}
      actions={
        <div role="group" aria-label={t("calSpan")} className="flex gap-1">
          {DAYS.map((d) => (
            <button key={d} type="button" aria-pressed={d === days} onClick={() => setDays(d)} className={clsx("inline-flex h-7 items-center rounded-lg border px-2 text-xs font-medium", d === days ? "border-accent bg-accent-soft text-fg" : "border-line text-fg-muted hover:bg-surface-2")}>
              {t("lastDays", { n: d })}
            </button>
          ))}
        </div>
      }
    >
      <p className="mb-2 text-sm text-fg-muted">{t("calNewBody")}</p>
      {hypo.error ? (
        <ErrorState error={hypo.error} onRetry={() => hypo.refetch()} />
      ) : !hypo.data ? (
        <Loading label={t("loading")} />
      ) : rows.length === 0 ? (
        <p className="text-sm text-fg-muted">{t("calNoEvents")}</p>
      ) : (
        <>
          <div className="mb-1 flex items-center justify-between text-xs text-fg-muted">
            <span role="status">{t("calPicked", { n: picked.size, total: rows.length })}</span>
            <span className="flex gap-2">
              <button type="button" className="text-link hover:underline" onClick={() => setPicked(new Set(rows.slice(0, 200).map((r) => r.id)))}>
                {t("pickAll")}
              </button>
              <button type="button" className="text-link hover:underline" onClick={() => setPicked(new Set())}>
                {t("pickNone")}
              </button>
            </span>
          </div>
          <ul aria-label={t("calEventList")} className="max-h-72 overflow-y-auto rounded-lg border border-line">
            {rows.map((r) => (
              <li key={r.id} className="border-b border-line px-2 py-1 text-sm last:border-b-0">
                <Checkbox checked={picked.has(r.id)} onChange={(on) => toggle(r.id, on)}>
                  <span className="tabular-nums">{when(r.time)}</span>
                  <span className="ms-2 text-fg-muted">{t("eventDetail", { type: r.type, mag: num(r.magnitude, 1), depth: num(r.depth_km, 1) })}</span>
                </Checkbox>
              </li>
            ))}
          </ul>
        </>
      )}
      <div className="mt-[var(--d-gap-s)] grid grid-cols-3 gap-2">
        {(["lapse_factor", "min_lapse_s", "window_s"] as const).map((k) => (
          <Field key={k} label={t(`param_${k}`)} hint={t(`paramHint_${k}`)} error={bad[k] ? t(`paramBad_${k}`) : null}>
            <Input type="number" step="any" value={p[k]} invalid={bad[k]} onChange={(e) => setP({ ...p, [k]: e.target.value })} />
          </Field>
        ))}
      </div>
      <div className="mt-[var(--d-gap-s)] flex flex-wrap items-center gap-2">
        <Button variant="primary" disabled={!ready || run.isPending} disabledReason={reason} loading={run.isPending} onClick={submit}>
          {!run.isPending && <Play aria-hidden className="size-4" />}
          {t("calRun")}
        </Button>
        {run.error != null && <ErrorState error={run.error} />}
      </div>
    </Panel>
  );
}

function Review({ id, volcano }: { id: string; volcano: Volcano }) {
  const t = useAT();
  const q = useCalibration(id);
  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  if (!q.data) return <Loading label={t("loading")} />;
  const c = q.data;
  return (
    <Panel
      id="cal-review"
      title={t("calReviewTitle")}
      actions={
        <span className="flex gap-1">
          <Badge tone={STATUS_TONE[c.status]}>{t(`status_${c.status}`)}</Badge>
          {c.status === "done" && <Badge tone={REVIEW_TONE[c.review]}>{t(`review_${c.review}`)}</Badge>}
        </span>
      }
    >
      <p className="mb-[var(--d-gap-s)] text-sm text-fg-muted">
        {t("calMeta", { by: c.created_by || "—", at: when(c.created_at), n: c.events, lapse: num(c.params.lapse_factor ?? null, 1), min: num(c.params.min_lapse_s ?? null), window: num(c.params.window_s ?? null) })}
      </p>
      {c.status === "failed" ? (
        <EmptyState title={t("calFailed")} description={c.error} headingLevel={3} />
      ) : c.status !== "done" ? (
        <Loading label={t("calRunning")} />
      ) : (
        <div className="grid gap-[var(--d-gap-s)]">
          <FactorChart cal={c} current={volcano.settings.site_factors} />
          <PerEvent cal={c} />
          {c.review === "pending" ? <Decide cal={c} /> : <p className="text-sm text-fg-muted">{t("calReviewed", { decision: t(`review_${c.review}`), by: c.reviewed_by || "—", at: when(c.reviewed_at) })}{c.note ? ` · ${c.note}` : ""}</p>}
        </div>
      )}
    </Panel>
  );
}

/** Each station's new factor with its scatter, against the factor in force when it ran and the one in force now, on a log axis. */
function FactorChart({ cal, current }: { cal: Calibration; current: Record<string, number> }) {
  const t = useAT();
  const rows = Object.entries(cal.factors).sort(([a], [b]) => a.localeCompare(b));
  const all = rows.flatMap(([st, f]) => [f.factor * 10 ** f.scatter_log10, f.factor / 10 ** f.scatter_log10, cal.previous[st] ?? 1, current[st] ?? 1]);
  const lo = Math.log10(Math.min(0.5, ...all)) - 0.05;
  const hi = Math.log10(Math.max(2, ...all)) + 0.05;
  const W = 520;
  const L = 80;
  const R = 12;
  const rowH = 22;
  const H = rows.length * rowH + 4;
  const x = (v: number) => L + ((Math.log10(v) - lo) / (hi - lo)) * (W - L - R);
  const ticks = [0.25, 0.5, 1, 2, 4, 8].filter((v) => Math.log10(v) >= lo && Math.log10(v) <= hi);
  const summary = rows.map(([st, f]) => t("factorRow", { station: st, factor: num(f.factor, 2), previous: num(cal.previous[st] ?? 1, 2) })).join("; ");
  return (
    <figure className="m-0">
      <figcaption className="mb-1 text-xs font-medium text-fg-muted">{t("factorChart")}</figcaption>
      <div role="group" tabIndex={0} aria-label={t("factorChart")} className="max-h-[60dvh] max-w-3xl overflow-y-auto">
        <svg role="img" aria-label={`${t("factorChart")}. ${summary}`} viewBox={`0 0 ${W} ${H}`} className="block w-full">
          {ticks.map((v) => (
            <line key={v} x1={x(v)} x2={x(v)} y1={0} y2={H} stroke={v === 1 ? "var(--c-fg-muted)" : "var(--c-line)"} />
          ))}
          {rows.map(([st, f], i) => {
            const y = i * rowH + rowH / 2;
            const s = 10 ** f.scatter_log10;
            const prev = cal.previous[st] ?? 1;
            return (
              <g key={st}>
                <text x={L - 6} y={y + 4} textAnchor="end" fontSize={12} fill="var(--c-fg)">
                  {st}
                </text>
                <line x1={x(prev)} x2={x(f.factor)} y1={y} y2={y} stroke="var(--c-fg-subtle)" strokeDasharray="2 2" />
                <rect x={x(f.factor / s)} y={y - 4} width={Math.max(1, x(f.factor * s) - x(f.factor / s))} height={8} rx={2} fill="var(--c-accent)" fillOpacity={0.25} />
                <circle cx={x(prev)} cy={y} r={4.5} fill="var(--c-surface)" stroke="var(--c-fg-muted)" strokeWidth={1.5} />
                {current[st] !== undefined && Math.abs((current[st] ?? 1) - prev) > 1e-6 && <path d={`M${x(current[st]!) - 4},${y - 4} l8,8 m0,-8 l-8,8`} stroke="var(--c-warn)" strokeWidth={1.5} />}
                <circle cx={x(f.factor)} cy={y} r={5} fill="var(--c-accent)" />
              </g>
            );
          })}
        </svg>
        <svg aria-hidden viewBox={`0 0 ${W} 20`} className="sticky bottom-0 block w-full bg-surface">
          {ticks.map((v) => (
            <text key={v} x={x(v)} y={15} textAnchor="middle" fontSize={12} fill="var(--c-fg-muted)">{v}</text>
          ))}
        </svg>
      </div>
      <ul className="mt-1 flex flex-wrap gap-x-[var(--d-gap)] gap-y-1 text-xs text-fg-muted">
        <li className="flex items-center gap-1.5">
          <svg aria-hidden width={12} height={12}>
            <circle cx={6} cy={6} r={5} fill="var(--c-accent)" />
          </svg>
          {t("legendNew")}
        </li>
        <li className="flex items-center gap-1.5">
          <svg aria-hidden width={12} height={12}>
            <circle cx={6} cy={6} r={4.5} fill="var(--c-surface)" stroke="var(--c-fg-muted)" strokeWidth={1.5} />
          </svg>
          {t("legendPrevious")}
        </li>
        <li className="flex items-center gap-1.5">
          <span aria-hidden className="inline-block h-2 w-5 rounded-sm bg-accent/25" />
          {t("legendScatter")}
        </li>
        <li className="flex items-center gap-1.5">
          <svg aria-hidden width={12} height={12}>
            <path d="M2,2 l8,8 m0,-8 l-8,8" stroke="var(--c-warn)" strokeWidth={1.5} />
          </svg>
          {t("legendCurrent")}
        </li>
      </ul>
    </figure>
  );
}

function PerEvent({ cal }: { cal: Calibration }) {
  const t = useAT();
  if (!cal.per_event.length) return null;
  return (
    <details className="rounded-lg border border-line">
      <summary className="cursor-pointer px-[min(0.75rem,var(--d-pad))] py-1.5 text-sm font-medium text-fg">{t("perEventTitle", { used: cal.per_event.filter((e) => e.used).length, n: cal.per_event.length })}</summary>
      <div role="group" tabIndex={0} aria-label={t("calEventList")} className="max-h-96 overflow-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-start text-xs text-fg-muted">
              <th scope="col" className="px-[min(0.75rem,var(--d-pad))] py-1 text-start font-medium">{t("colEvent")}</th>
              <th scope="col" className="px-[min(0.75rem,var(--d-pad))] py-1 text-end font-medium">{t("colMagnitude")}</th>
              <th scope="col" className="px-[min(0.75rem,var(--d-pad))] py-1 text-end font-medium">{t("colLapse")}</th>
              <th scope="col" className="px-[min(0.75rem,var(--d-pad))] py-1 text-end font-medium">{t("colStations")}</th>
              <th scope="col" className="px-[min(0.75rem,var(--d-pad))] py-1 text-start font-medium">{t("colUsed")}</th>
            </tr>
          </thead>
          <tbody>
            {cal.per_event.map((e) => (
              <tr key={e.id} className="border-t border-line">
                <td className="px-[min(0.75rem,var(--d-pad))] py-1 tabular-nums">{e.time ? when(e.time) : e.id}</td>
                <td className="px-[min(0.75rem,var(--d-pad))] py-1 text-end tabular-nums">{num(e.magnitude, 1)}</td>
                <td className="px-[min(0.75rem,var(--d-pad))] py-1 text-end tabular-nums">{t("seconds", { value: num(e.lapse_s, 1) })}</td>
                <td className="px-[min(0.75rem,var(--d-pad))] py-1 text-end tabular-nums">{Object.keys(e.amplitudes).length}</td>
                <td className="px-[min(0.75rem,var(--d-pad))] py-1">{e.used ? t("used") : t("notUsed", { reason: e.reason })}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

function Decide({ cal }: { cal: Calibration }) {
  const t = useAT();
  const notify = useNotify();
  const perms = useAslPermissions();
  const review = useReview();
  const [note, setNote] = useState("");
  const canReview = perms.can(CALIBRATE);
  const canAccept = canReview && perms.can(SETTINGS_UPDATE);
  const go = (decision: "accepted" | "rejected") =>
    review.mutate({ cal, decision, note }, { onSuccess: () => notify({ type: "success", header: t(decision === "accepted" ? "calAccepted" : "calRejected") }) });
  return (
    <div className="grid gap-2 rounded-lg border border-line bg-surface-2 p-[min(0.75rem,var(--d-pad))]">
      <p className="text-sm text-fg">{t("decideBody")}</p>
      <Field label={t("note")}>
        <Textarea value={note} maxLength={500} rows={2} onChange={(e) => setNote(e.target.value)} />
      </Field>
      <div className="flex flex-wrap gap-2">
        <Button variant="primary" disabled={!canAccept || review.isPending} disabledReason={canReview ? perms.reason(SETTINGS_UPDATE) : perms.reason(CALIBRATE)} loading={review.isPending && review.variables?.decision === "accepted"} onClick={() => go("accepted")}>
          <Check aria-hidden className="size-4" />
          {t("accept")}
        </Button>
        <Button disabled={!canReview || review.isPending} disabledReason={perms.reason(CALIBRATE)} loading={review.isPending && review.variables?.decision === "rejected"} onClick={() => go("rejected")}>
          <X aria-hidden className="size-4" />
          {t("reject")}
        </Button>
      </div>
      {review.error != null && <ErrorState error={review.error} />}
    </div>
  );
}
