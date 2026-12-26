import { useId, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { Calculator, Save, Trash2, X } from "lucide-react";
import clsx from "clsx";
import { useNotify } from "@openkaldera/app-sdk";
import { Badge, Button, Checkbox, ConfirmDialog, Dialog, ErrorState, Field, FigureButton, FillHeight, IconButton, Input, Loading, Select, Textarea } from "@openkaldera/ui";
import { useCriteriaInputs, useDeleteFit, useFfmInputs, useFit, useFits, usePreview, useSaveFit, useTiltStations, type FitBody } from "../api/client";
import type { Fit, Result, Skill, StoredFit, Volcano } from "../api/schemas";
import { DecisionNotice, FcWorkspace, FITS, fromLocalInput, hoursText, num, RULES_READ, short, shortInZone, toLocalInput, useFcPermissions, useFT, useVolcano, when } from "../shared/frame";
import { kindText } from "../shared/text";
import { InversePlot, METHOD_COLOR, MIN_INVERSE, plotHeight } from "./InversePlot";

const H = 3600_000;

type Form = { kind: string; station: string; types: string[]; start: string; end: string; bin_h: string; linear: boolean; mle: boolean; pFixed: boolean; p: string; fit_start: string; observed_tf: string };

function initialForm(): Form {
  const end = Math.floor(Date.now() / H) * H;
  return { kind: "event_rate", station: "", types: [], start: toLocalInput(new Date(end - 30 * 24 * H).toISOString()), end: toLocalInput(new Date(end).toISOString()), bin_h: "6", linear: true, mle: true, pFixed: false, p: "1", fit_start: "", observed_tf: "" };
}

function bodyOf(volcano: string, f: Form): FitBody {
  const input: FitBody["input"] = { kind: f.kind };
  if (f.station) input.station = f.station;
  if (f.kind === "event_rate" && f.types.length) input.types = f.types;
  return {
    volcano,
    input,
    start: fromLocalInput(f.start) || undefined,
    end: fromLocalInput(f.end) || undefined,
    bin_h: Number(f.bin_h),
    methods: [...(f.linear ? ["linear"] : []), ...(f.mle ? ["mle"] : [])],
    p: f.pFixed ? Number(f.p) : null,
    fit_start: fromLocalInput(f.fit_start) || null,
    observed_tf: fromLocalInput(f.observed_tf) || null,
  };
}

export function FfmPage() {
  const t = useFT();
  const { volcano } = useVolcano();
  // Without a volcano the frame says why, so its panes are never drawn empty.
  if (!volcano) return <FcWorkspace title={t("ffmTitle")} side={{ label: t("ffmFormTitle"), children: null }}>{null}</FcWorkspace>;
  return <Ffm key={volcano.id} volcano={volcano} />;
}

function Ffm({ volcano }: { volcano: Volcano }) {
  const t = useFT();
  const notify = useNotify();
  const perms = useFcPermissions();
  const [params, setParams] = useSearchParams();
  const fitId = params.get("fit");
  const stored = useFit(fitId);
  const [form, setForm] = useState<Form>(initialForm);
  const preview = usePreview();
  const save = useSaveFit();
  const [saving, setSaving] = useState(false);
  const body = bodyOf(volcano.id, form);
  const closeFit = () => {
    const p = new URLSearchParams(params);
    p.delete("fit");
    setParams(p, { replace: true });
  };
  const compute = () => {
    if (fitId) closeFit();
    preview.mutate(body);
  };
  const shown: { result: Result; title: string; stored?: StoredFit } | null = fitId
    ? stored.data
      ? { result: stored.data.result, title: stored.data.label, stored: stored.data }
      : null
    : preview.data
      ? { result: preview.data.result, title: t("previewTitle") }
      : null;
  return (
    <FcWorkspace
      title={t("ffmTitle")}
      side={{
        label: t("ffmFormTitle"),
        storageKey: "forecast.ffm.form",
        children: <FfmForm volcano={volcano} form={form} setForm={setForm} onSubmit={compute} busy={preview.isPending} onSave={() => setSaving(true)} canSave={perms.can(FITS)} canReadInputs={perms.can(RULES_READ)} />,
      }}
      bottom={{ label: t("fitsTitle"), storageKey: "forecast.ffm.fits", children: <FitsList volcano={volcano} /> }}
    >
      <div className="flex min-w-0 flex-col gap-[var(--d-gap-s)] bg-surface p-[min(1rem,var(--d-pad))] max-lg:rounded-xl max-lg:border max-lg:border-line lg:grow">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="type-heading text-fg">{shown?.title ?? t("ffmPlotTitle")}</h2>
          {shown?.stored && (
            <span className="flex flex-wrap items-center gap-2 text-xs text-fg-muted">
              <span>{t("storedBy", { who: shown.stored.created_by, when: shortInZone(shown.stored.created_at) })}</span>
              <Button size="sm" variant="ghost" onClick={closeFit}>
                <X aria-hidden className="size-4" />
                {t("closeFit")}
              </Button>
            </span>
          )}
        </div>
        {fitId && stored.error ? (
          <ErrorState error={stored.error} onRetry={() => void stored.refetch()} />
        ) : fitId && !stored.data ? (
          <Loading label={t("loading")} />
        ) : preview.error && !fitId ? (
          <ErrorState error={preview.error} onRetry={compute} />
        ) : preview.isPending ? (
          <Loading label={t("computing")} />
        ) : shown ? (
          <ResultView r={shown.result} stored={shown.stored} />
        ) : (
          <>
            <DecisionNotice />
            <p className="text-sm text-fg-muted">{t("ffmDescription", { volcano: volcano.display_name })}</p>
            <p className="text-sm text-fg-muted">{t("ffmIntro")}</p>
          </>
        )}
      </div>
      <Dialog
        open={saving}
        title={t("saveFitTitle")}
        description={t("saveFitBody")}
        onClose={() => {
          setSaving(false);
          save.reset();
        }}
        footer={
          <>
            <Button onClick={() => setSaving(false)}>{t("cancel")}</Button>
            <Button form="fc-save-fit" type="submit" variant="primary" loading={save.isPending}>
              {t("saveFit")}
            </Button>
          </>
        }
      >
        <SaveFitForm
          onSave={(label, note) =>
            save.mutate(
              { ...body, label, note },
              {
                onSuccess: (f) => {
                  notify({ type: "success", header: t("fitSaved", { label: f.label }) });
                  setSaving(false);
                  const p = new URLSearchParams(params);
                  p.set("fit", f.id);
                  setParams(p, { replace: true });
                },
              },
            )
          }
        />
        {save.error ? (
          <div className="mt-[var(--d-gap-s)]">
            <ErrorState error={save.error} />
          </div>
        ) : null}
      </Dialog>
    </FcWorkspace>
  );
}

function FfmForm({ volcano, form, setForm, onSubmit, busy, onSave, canSave, canReadInputs }: {
  volcano: Volcano;
  form: Form;
  setForm: (f: Form) => void;
  onSubmit: () => void;
  busy: boolean;
  onSave: () => void;
  canSave: boolean;
  canReadInputs: boolean;
}) {
  const t = useFT();
  const listId = useId();
  const kinds = useFfmInputs();
  const ci = useCriteriaInputs(canReadInputs ? volcano.id : null);
  const tilt = useTiltStations(form.kind === "tilt_rate" ? volcano.id : null);
  const set = (p: Partial<Form>) => setForm({ ...form, ...p });
  const kind = kinds.data?.kinds.find((k) => k.kind === form.kind);
  const stations = form.kind === "tilt_rate" ? (tilt.data ?? []) : (ci.data?.stations ?? []);
  const methodsOk = form.linear || form.mle;
  const binOk = Number(form.bin_h) >= 0.25 && Number(form.bin_h) <= 48;
  const pOk = !form.pFixed || (Number(form.p) >= 0.5 && Number(form.p) <= 2);
  const stationOk = kind?.station !== "required" || /^[A-Z0-9]{1,8}\.[A-Z0-9-]{1,8}$/.test(form.station);
  const rangeOk = !!form.start && !!form.end && fromLocalInput(form.start) < fromLocalInput(form.end);
  const why = !stationOk ? t("ffmNeedStation") : !rangeOk ? t("ffmRangeBad") : !binOk ? t("ffmBinBad") : !methodsOk ? t("ffmNeedMethod") : !pOk ? t("ffmPBad") : undefined;
  if (kinds.error) return <ErrorState error={kinds.error} onRetry={() => void kinds.refetch()} />;
  return (
    <form
      className="flex flex-col gap-[var(--d-gap-s)]"
      onSubmit={(e) => {
        e.preventDefault();
        if (!why) onSubmit();
      }}
    >
      <div className="grid grid-cols-2 gap-[var(--d-gap-s)]">
        <Field label={t("ffmInput")}>
          <Select
            value={form.kind}
            onChange={(e) => set({ kind: e.target.value, station: "", types: [], bin_h: e.target.value === "tilt_rate" ? "24" : form.bin_h === "24" ? "6" : form.bin_h })}
            options={(kinds.data?.kinds ?? [{ kind: "event_rate", unit: "", counts: true, station: "none" as const }]).map((k) => ({ value: k.kind, label: kindText(t, k.kind) }))}
          />
        </Field>
        {kind && kind.station !== "none" ? (
          <Field label={kind.station === "required" ? t("station") : t("stationOptional")} error={form.station && !stationOk ? t("problem_station") : undefined}>
            {form.kind === "tilt_rate" ? (
              <Select value={form.station} onChange={(e) => set({ station: e.target.value })} options={[{ value: "", label: t("firstStation") }, ...stations.map((s) => ({ value: s, label: s }))]} />
            ) : (
              <Input value={form.station} list={listId} placeholder="NET.STA" className="font-mono" onChange={(e) => set({ station: e.target.value.toUpperCase().trim() })} />
            )}
          </Field>
        ) : (
          <Field label={t("binH")} error={binOk ? undefined : t("ffmBinBad")}>
            <Input type="number" min={0.25} max={48} step="any" value={form.bin_h} onChange={(e) => set({ bin_h: e.target.value })} />
          </Field>
        )}
      </div>
      <datalist id={listId}>
        {stations.map((s) => (
          <option key={s} value={s} />
        ))}
      </datalist>
      {form.kind === "event_rate" && (ci.data?.event_types.length ?? 0) > 0 && (
        <div role="group" aria-label={t("eventTypes")} className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-fg-muted">{form.types.length ? t("eventTypes") : t("eventTypesAll")}</span>
          {ci.data!.event_types.map((ty) => {
            const on = form.types.includes(ty);
            return (
              <button
                key={ty}
                type="button"
                aria-pressed={on}
                onClick={() => set({ types: on ? form.types.filter((x) => x !== ty) : [...form.types, ty].sort() })}
                className={clsx("rounded border px-1.5 py-0.5 font-mono text-xs", on ? "border-accent bg-accent-soft text-fg" : "border-line text-fg-muted hover:text-fg")}
              >
                {ty}
              </button>
            );
          })}
        </div>
      )}
      <div className="grid grid-cols-2 gap-[var(--d-gap-s)]">
        <Field label={t("startUtc")}>
          <Input type="datetime-local" value={form.start} onChange={(e) => set({ start: e.target.value })} />
        </Field>
        <Field label={t("endUtc")}>
          <Input type="datetime-local" value={form.end} onChange={(e) => set({ end: e.target.value })} />
        </Field>
        {kind && kind.station !== "none" && (
          <Field label={t("binH")} error={binOk ? undefined : t("ffmBinBad")}>
            <Input type="number" min={0.25} max={48} step="any" value={form.bin_h} onChange={(e) => set({ bin_h: e.target.value })} />
          </Field>
        )}
        <Field label={t("fitStartUtc")} hint={t("fitStartHint")}>
          <Input type="datetime-local" value={form.fit_start} onChange={(e) => set({ fit_start: e.target.value })} />
        </Field>
        <Field label={t("observedUtc")} hint={t("observedHint")}>
          <Input type="datetime-local" value={form.observed_tf} onChange={(e) => set({ observed_tf: e.target.value })} />
        </Field>
      </div>
      <fieldset className="flex flex-col gap-1.5">
        <legend className="mb-1 text-xs font-medium text-fg">{t("methods")}</legend>
        <Checkbox checked={form.linear} onChange={(v) => set({ linear: v })}>
          {t("method_linear")}
        </Checkbox>
        <Checkbox checked={form.mle} onChange={(v) => set({ mle: v })}>
          {t("method_mle")}
        </Checkbox>
      </fieldset>
      {form.mle && (
        <div className="grid grid-cols-2 items-end gap-[var(--d-gap-s)]">
          <Field label={t("pMode")}>
            <Select value={form.pFixed ? "fixed" : "fit"} onChange={(e) => set({ pFixed: e.target.value === "fixed" })} options={[{ value: "fit", label: t("pFit") }, { value: "fixed", label: t("pFixed") }]} />
          </Field>
          {form.pFixed && (
            <Field label={t("pValue")} error={pOk ? undefined : t("ffmPBad")}>
              <Input type="number" min={0.5} max={2} step={0.05} value={form.p} onChange={(e) => set({ p: e.target.value })} />
            </Field>
          )}
        </div>
      )}
      <div className="flex flex-wrap gap-2 bg-surface py-2 lg:sticky lg:bottom-0 lg:border-t lg:border-line">
        <Button type="submit" variant="primary" loading={busy} disabled={!!why} disabledReason={why}>
          <Calculator aria-hidden className="size-4" />
          {t("compute")}
        </Button>
        {canSave && (
          <Button onClick={onSave} disabled={!!why} disabledReason={why}>
            <Save aria-hidden className="size-4" />
            {t("saveFit")}
          </Button>
        )}
      </div>
    </form>
  );
}

function ResultView({ r, stored }: { r: Result; stored?: StoredFit }) {
  const t = useFT();
  return (
    <div data-figure-root className="relative flex min-w-0 flex-col gap-[var(--d-gap-s)] lg:min-h-0 lg:flex-1">
      <div className="flex shrink-0 flex-col gap-[var(--d-gap-s)] xl:flex-row xl:*:flex-1">
        <DecisionNotice text={r.label} />
        {r.warnings.length > 0 && (
          <ul className="rounded-lg border border-warn/40 bg-warn-soft px-[min(0.75rem,var(--d-pad))] py-2 text-xs text-fg" aria-label={t("warnings")}>
            {r.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        )}
        <span className="self-end xl:!flex-none xl:self-start">
          <FigureButton title={t("ffmTitle")} />
        </span>
      </div>
      {r.bins ? (
        <FillHeight min={plotHeight(r, MIN_INVERSE)} fallback={plotHeight(r, 280)}>
          {(h) => <InversePlot r={r} height={h} />}
        </FillHeight>
      ) : (
        <p className="text-sm text-fg-muted">{t("noSeries")}</p>
      )}
      <div className="grid shrink-0 gap-2 md:grid-cols-2">
        {Object.values(r.fits).map((f) => (
          <FitCard key={f.method} f={f} skill={r.skill[f.method]} />
        ))}
      </div>
      {stored?.note && <p className="text-sm text-fg-muted">“{stored.note}”</p>}
    </div>
  );
}

function FitCard({ f, skill }: { f: Fit; skill?: Skill }) {
  const t = useFT();
  const row = (label: string, value: string) => (
    <div className="flex justify-between gap-2">
      <dt className="text-fg-muted">{label}</dt>
      <dd className="tabular-nums text-fg">{value}</dd>
    </div>
  );
  return (
    <section aria-label={t(f.method === "mle" ? "method_mle" : "method_linear")} className="rounded-lg border border-line p-[min(0.75rem,var(--d-pad))] text-xs" style={{ borderInlineStartColor: METHOD_COLOR[f.method], borderInlineStartWidth: 4 }}>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-medium text-fg">{t(f.method === "mle" ? "method_mle" : "method_linear")}</h3>
        <Badge tone={f.ok ? "ok" : "warn"}>{f.ok ? t("fitOk") : t("fitNotOk")}</Badge>
      </div>
      {f.ok ? (
        <p className="mb-2 text-sm text-fg">
          {t("tfAt", { when: when(f.tf) })}
          <span className="block text-xs text-fg-muted">{t("windowText", { lo: when(f.lo), hi: f.hi ? when(f.hi) : t("openEnded") })}</span>
        </p>
      ) : null}
      {f.reason && <p className="mb-2 text-fg-muted">{f.reason}</p>}
      <dl className="grid grid-cols-1 gap-x-[var(--d-gap)] gap-y-0.5 sm:grid-cols-2">
        {row(t("pExp"), num(f.p, 2))}
        {f.method === "linear" ? row("R²", num(f.r2, 3)) : row(t("logLik"), num(f.loglik, 1))}
        {row(t("binsUsed"), num(f.n))}
        {skill && row(t("coverage"), skill.coverage === null ? "—" : `${num(skill.coverage * 100)} %`)}
        {skill && row(t("medianError"), hoursText(t, skill.median_error_h))}
        {skill && row(t("spread"), hoursText(t, skill.spread_h))}
        {skill && row(t("firstHitLead"), hoursText(t, skill.first_hit_lead_h))}
        {skill && row(t("skillRef"), t(skill.reference === "observed" ? "refObserved" : "refFinal"))}
      </dl>
    </section>
  );
}

function SaveFitForm({ onSave }: { onSave: (label: string, note: string) => void }) {
  const t = useFT();
  const [label, setLabel] = useState("");
  const [note, setNote] = useState("");
  return (
    <form
      id="fc-save-fit"
      className="flex flex-col gap-[var(--d-gap-s)]"
      onSubmit={(e) => {
        e.preventDefault();
        if (label.trim()) onSave(label.trim(), note.trim());
      }}
    >
      <Field label={t("fitLabel")}>
        <Input value={label} maxLength={120} required onChange={(e) => setLabel(e.target.value)} />
      </Field>
      <Field label={t("fitNote")}>
        <Textarea rows={3} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} />
      </Field>
    </form>
  );
}

function FitsList({ volcano }: { volcano: Volcano }) {
  const t = useFT();
  const notify = useNotify();
  const perms = useFcPermissions();
  const q = useFits(volcano.id);
  const del = useDeleteFit();
  const [doomed, setDoomed] = useState<StoredFit | null>(null);
  const [params, setParams] = useSearchParams();
  if (q.error) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (!q.data) return <Loading label={t("loading")} />;
  if (q.data.length === 0) return <p className="text-sm text-fg-muted">{t("noFits")}</p>;
  const open = (id: string) => {
    const p = new URLSearchParams(params);
    p.set("fit", id);
    return `?${p.toString()}`;
  };
  return (
    <>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <caption className="sr-only">{t("fitsTable", { n: q.data.length })}</caption>
          <thead className="text-xs text-fg-muted">
            <tr>
              <th scope="col" className="px-2 py-1 text-start">{t("fitLabel")}</th>
              <th scope="col" className="px-2 py-1 text-start">{t("ffmInput")}</th>
              <th scope="col" className="px-2 py-1 text-start">{t("forecastCol")}</th>
              <th scope="col" className="px-2 py-1 text-start">{t("savedCol")}</th>
              <th scope="col" className="px-2 py-1 text-end">
                <span className="sr-only">{t("actions")}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {q.data.map((f) => (
              <tr key={f.id} className={clsx("border-t border-line", params.get("fit") === f.id && "bg-accent-soft")}>
                <td className="px-2 py-1.5">
                  <Link to={open(f.id)} className="font-medium text-link hover:underline">
                    {f.label}
                  </Link>
                </td>
                <td className="px-2 py-1.5 text-fg-muted">
                  {kindText(t, f.input.kind)}
                  {f.input.station ? ` ${f.input.station}` : ""}
                  {f.input.types?.length ? ` (${f.input.types.join(", ")})` : ""}
                </td>
                <td className="px-2 py-1.5">
                  <span className="flex flex-wrap gap-x-[var(--d-gap-s)] gap-y-0.5 text-xs">
                    {Object.values(f.result.fits).map((x) => (
                      <span key={x.method} className={x.ok ? "text-fg" : "text-fg-muted"}>
                        <span style={{ color: METHOD_COLOR[x.method] }}>■</span> {x.ok ? short(x.tf) : t("fitNotOk")}
                      </span>
                    ))}
                  </span>
                </td>
                <td className="px-2 py-1.5 text-xs text-fg-muted">
                  {f.created_by} · {short(f.created_at)}
                </td>
                <td className="px-2 py-1.5 text-end">
                  {perms.can(FITS) && <IconButton label={t("deleteFit", { label: f.label })} icon={Trash2} onClick={() => setDoomed(f)} />}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ConfirmDialog
        open={!!doomed}
        title={t("deleteFitTitle", { label: doomed?.label ?? "" })}
        description={t("deleteFitBody")}
        confirmLabel={t("delete")}
        busy={del.isPending}
        error={del.error}
        onCancel={() => {
          setDoomed(null);
          del.reset();
        }}
        onConfirm={() =>
          doomed &&
          del.mutate(doomed.id, {
            onSuccess: () => {
              notify({ type: "success", header: t("fitDeleted", { label: doomed.label }) });
              if (params.get("fit") === doomed.id) {
                const p = new URLSearchParams(params);
                p.delete("fit");
                setParams(p, { replace: true });
              }
              setDoomed(null);
            },
          })
        }
      />
    </>
  );
}
