/** Importing QuakeML into an external catalogue: plan it against a local catalogue, look at the plan, then apply it. */
import { useMemo, useState } from "react";
import { Link, useParams } from "react-router";
import { formatNumber, useDisplayZone, useT } from "@openkaldera/app-sdk";
import { Alert, Badge, Button, Card, CardHeader, ConfirmDialog, EmptyState, ErrorState, Field, Input, linkButtonClass, Loading, PageHeader, Select, type Tone } from "@openkaldera/ui";
import { zoneLabel } from "@openkaldera/wavecharts";
import {
  DEFAULT_TOLERANCE,
  MAIN,
  summitOf,
  useCatalogueDoc,
  useCatalogueRights,
  useCatalogues,
  useEventTypes,
  useImportEvents,
  useVolcanoes,
  type Catalogue,
  type ImportAction,
  type ImportPlan,
  type ImportBody,
} from "../api";
import { pickerMessages } from "../messages";
import { zonedDate, zonedMidnight } from "../shared/range/range";
import { formatMagnitude, localTime } from "../shared/util";
import { catalogueName, KindBadge } from "./CatalogueSwitcher";
import { volcanoesOf } from "./current";
import { MatchMap } from "./MatchMap";
import { MatchTimeline } from "./MatchTimeline";
import { parseTolerance, planDrawing, toleranceForm } from "./matchData";
import { ToleranceFields } from "./SourceFields";

const MAX_BYTES = 32 * 1024 * 1024;
const MAX_FETCH_DAYS = 366;
const ROWS_SHOWN = 500;
const DAY = 86_400_000;

export const ACTION_TONE: Record<ImportAction, Tone> = { new: "ok", update: "info", unchanged: "neutral", skip: "warn" };
const TONE_TEXT: Record<Tone, string> = { ok: "text-ok", info: "text-info", warn: "text-warn", bad: "text-bad", neutral: "text-fg" };

export function ImportPage() {
  const t = useT(pickerMessages);
  const { id = "" } = useParams();
  const doc = useCatalogueDoc(id);
  if (doc.isPending) return <Loading label={t("loading")} />;
  if (doc.isError) {
    return (doc.error as { status?: number }).status === 404 ? (
      <EmptyState headingLevel={1} title={t("catalogueNotFound")} description={t("catalogueNotFoundBody")} />
    ) : (
      <ErrorState error={doc.error} onRetry={() => doc.refetch()} />
    );
  }
  if (doc.data.kind !== "external") return <EmptyState headingLevel={1} title={t("extImportOnlyExternal")} description={t("extImportOnlyExternalBody")} />;
  return <ImportForm c={doc.data} />;
}

async function readText(file: File): Promise<string> {
  if (typeof file.text === "function") return file.text();
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result ?? ""));
    r.onerror = () => reject(r.error);
    r.readAsText(file);
  });
}

function ImportForm({ c }: { c: Catalogue }) {
  const t = useT(pickerMessages);
  const rights = useCatalogueRights(c);
  const volcanoes = useVolcanoes();
  const types = useEventTypes();
  const catalogues = useCatalogues();
  const imp = useImportEvents(c.id);
  const covered = volcanoesOf(volcanoes.data, c);
  const fdsnws = c.settings.source?.fdsnws ?? "";
  const agency = c.settings.source?.agency || c.id;
  const name = catalogueName(t, c);

  const [mode, setMode] = useState<"file" | "fetch">("file");
  const [file, setFile] = useState<{ name: string; text: string } | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [volcanoId, setVolcanoId] = useState("");
  const volcano = covered.find((v) => v.id === volcanoId) ?? covered[0] ?? null;
  const tz = useDisplayZone(volcano?.timezone);
  const [from, setFrom] = useState(() => zonedDate(Date.now() - 30 * DAY, tz));
  const [to, setTo] = useState(() => zonedDate(Date.now(), tz));
  const [radius, setRadius] = useState("150");
  const [minMag, setMinMag] = useState("");
  const [type, setType] = useState("");
  const [compareWith, setCompareWith] = useState(MAIN);
  const [tolerance, setTolerance] = useState(() => toleranceForm(c.settings.match ?? DEFAULT_TOLERANCE));
  const [sent, setSent] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);

  const activeTypes = (types.data ?? []).filter((x) => x.active);
  const others = (catalogues.data ?? []).filter((x) => x.id !== c.id && !x.archived_at);
  const compareOptions = (others.some((x) => x.id === MAIN) ? others : [{ id: MAIN, display_name: MAIN }, ...others]).map((x) => ({ value: x.id, label: catalogueName(t, x) }));
  const compareName = catalogueName(t, others.find((x) => x.id === compareWith) ?? { id: compareWith, display_name: compareWith });

  const match = parseTolerance(tolerance);
  const radiusKm = Number(radius);
  const radiusOk = radius.trim() !== "" && radiusKm > 0 && radiusKm <= 2000;
  const minMagOk = minMag.trim() === "" || Number.isFinite(Number(minMag));
  const fromT = /^\d{4}-\d{2}-\d{2}$/.test(from) ? zonedMidnight(from, tz) : NaN;
  const toT = /^\d{4}-\d{2}-\d{2}$/.test(to) ? zonedMidnight(to, tz) + DAY : NaN;
  const rangeOk = Number.isFinite(fromT) && Number.isFinite(toT) && fromT < toT && toT - fromT <= MAX_FETCH_DAYS * DAY;

  const request = useMemo((): ImportBody | null => {
    if (!volcano || !type || !match) return null;
    const common = { volcano: volcano.id, type, compare_with: compareWith, match };
    if (mode === "file") return file ? { quakeml: file.text, file_name: file.name, ...common } : null;
    if (!fdsnws || !rangeOk || !radiusOk || !minMagOk) return null;
    return {
      fetch: { start: new Date(fromT).toISOString(), end: new Date(toT).toISOString(), max_radius_km: radiusKm, ...(minMag.trim() ? { min_magnitude: Number(minMag) } : {}) },
      ...common,
    };
  }, [volcano, type, match?.time_s, match?.distance_km, match?.magnitude, compareWith, mode, file, fdsnws, rangeOk, radiusOk, minMagOk, fromT, toT, radiusKm, minMag]); // eslint-disable-line react-hooks/exhaustive-deps
  const key = request ? JSON.stringify(request) : null;
  const plan = imp.data;
  const stale = !!plan && !plan.applied && sent !== key;
  const reviewReason = rights.review ? undefined : t("extNeedReviewer");

  const run = (dry: boolean) => {
    if (!request) return;
    setSent(key);
    imp.mutate({ ...request, dry_run: dry }, { onSuccess: () => dry || setConfirm(false) });
  };

  const onFile = async (f: File | undefined) => {
    setFile(null);
    setFileError(null);
    if (!f) return;
    if (f.size > MAX_BYTES) {
      setFileError(t("extFileTooLarge"));
      return;
    }
    try {
      setFile({ name: f.name, text: await readText(f) });
    } catch {
      setFileError(t("extFileUnreadable"));
    }
  };

  return (
    <>
      <PageHeader
        title={t("extImportTitle", { name })}
        description={t("extImportDescription")}
        actions={
          <>
            <KindBadge kind={c.kind} agency={c.settings.source?.agency} />
            <Link to=".." relative="path" className={linkButtonClass()}>
              {t("extBackToCatalogue")}
            </Link>
          </>
        }
      />
      <div className="grid items-start gap-4 xl:grid-cols-[22rem_minmax(0,1fr)]">
        <Card>
          <CardHeader title={t("extImportFormTitle")} />
          <form
            className="flex flex-col gap-4 p-4"
            onSubmit={(e) => {
              e.preventDefault();
              run(true);
            }}
          >
            <fieldset>
              <legend className="mb-1.5 text-xs font-medium text-fg">{t("extSource")}</legend>
              <div className="flex flex-col gap-1.5 text-sm">
                <label className="inline-flex items-center gap-2">
                  <input type="radio" name="import-source" checked={mode === "file"} onChange={() => setMode("file")} className="accent-accent" />
                  {t("extSourceFile")}
                </label>
                <label className={`inline-flex items-center gap-2 ${fdsnws ? "" : "text-fg-muted"}`}>
                  <input type="radio" name="import-source" checked={mode === "fetch"} disabled={!fdsnws} onChange={() => setMode("fetch")} className="accent-accent" />
                  {fdsnws ? t("extSourceFetch", { agency }) : t("extSourceFetchNone")}
                </label>
              </div>
            </fieldset>
            {mode === "file" ? (
              <Field label={t("extFile")} hint={file ? t("extFileRead", { name: file.name, size: formatNumber(Math.ceil(file.text.length / 1024)) }) : t("extFileHint")} error={fileError}>
                <Input type="file" accept=".xml,.qml,.quakeml,application/xml,text/xml" onChange={(e) => void onFile(e.target.files?.[0])} />
              </Field>
            ) : (
              <>
                <p className="break-all text-xs text-fg-muted">{fdsnws}</p>
                <div className="grid grid-cols-2 gap-2">
                  <Field label={`${t("copyFrom")} (${zoneLabel(tz)})`}>
                    <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
                  </Field>
                  <Field label={`${t("copyTo")} (${zoneLabel(tz)})`} error={rangeOk ? null : t("extRangeInvalid")}>
                    <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
                  </Field>
                  <Field label={t("extRadius")}>
                    <Input type="number" min={1} max={2000} value={radius} onChange={(e) => setRadius(e.target.value)} />
                  </Field>
                  <Field label={t("extMinMagnitude")}>
                    <Input type="number" step="0.1" value={minMag} onChange={(e) => setMinMag(e.target.value)} />
                  </Field>
                </div>
              </>
            )}
            <Field label={t("copyVolcano")}>
              <Select value={volcano?.id ?? ""} onChange={(e) => setVolcanoId(e.target.value)} options={covered.map((v) => ({ value: v.id, label: v.display_name }))} />
            </Field>
            <Field label={t("extType")} hint={t("extTypeHint")}>
              <Select value={type} placeholder={t("extChooseType")} onChange={(e) => setType(e.target.value)} options={activeTypes.map((x) => ({ value: x.code, label: x.code }))} />
            </Field>
            <Field label={t("extCompareWith")}>
              <Select value={compareWith} onChange={(e) => setCompareWith(e.target.value)} options={compareOptions} />
            </Field>
            <ToleranceFields value={tolerance} onChange={setTolerance} />
            <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
              <Button type="submit" loading={imp.isPending && sent === key && imp.variables?.dry_run} disabled={!request || !rights.review} disabledReason={reviewReason}>
                {t("extPreview")}
              </Button>
              <Button
                variant="primary"
                disabled={!request || !rights.review || !plan || plan.applied || stale}
                disabledReason={reviewReason ?? (!plan || stale ? t("extPreviewFirst") : undefined)}
                onClick={() => setConfirm(true)}
              >
                {t("extApply")}
              </Button>
            </div>
          </form>
        </Card>

        <div className="flex min-w-0 flex-col gap-4">
          {imp.isError && !confirm && <ErrorState error={imp.error} />}
          {plan ? (
            <>
              {stale && <Alert type="warning">{t("extPlanStale")}</Alert>}
              {plan.applied && (
                <Alert type="success" header={t("extApplied")}>
                  {t("extAppliedBody", { created: plan.counts.new, updated: plan.counts.updated, name })}
                </Alert>
              )}
              <PlanView plan={plan} tz={tz} summit={summitOf(volcano, [])} leftLabel={agency} rightLabel={compareName} />
            </>
          ) : (
            <Card>
              <EmptyState title={t("extNoPlan")} description={t("extNoPlanBody")} />
            </Card>
          )}
        </div>
      </div>
      <ConfirmDialog
        open={confirm}
        tone="primary"
        title={t("extApplyTitle", { name })}
        description={plan ? t("extApplyBody", { created: plan.counts.new, updated: plan.counts.updated, skipped: plan.counts.skipped }) : undefined}
        confirmLabel={t("extApply")}
        busy={imp.isPending}
        error={imp.error}
        onCancel={() => setConfirm(false)}
        onConfirm={() => run(false)}
      />
    </>
  );
}

export function PlanView({ plan, tz, summit, leftLabel, rightLabel }: { plan: ImportPlan; tz: string; summit: { latitude: number; longitude: number } | null; leftLabel: string; rightLabel: string }) {
  const t = useT(pickerMessages);
  const drawing = useMemo(() => planDrawing(plan), [plan]);
  const tiles: { key: string; label: string; value: number; tone: Tone }[] = [
    { key: "new", label: t("extCountNew"), value: plan.counts.new, tone: "ok" },
    { key: "update", label: t("extCountUpdate"), value: plan.counts.updated, tone: "info" },
    { key: "unchanged", label: t("extCountUnchanged"), value: plan.counts.unchanged, tone: "neutral" },
    { key: "skip", label: t("extCountSkip"), value: plan.counts.skipped, tone: "warn" },
    { key: "matched", label: t("extCountMatched"), value: plan.counts.matched, tone: "ok" },
    { key: "local", label: t("extCountLocalOnly", { name: rightLabel }), value: plan.counts.local_only, tone: "neutral" },
  ];
  return (
    <>
      <div className="grid items-start gap-4 md:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
        <Card className="w-full max-w-xl p-3">
          <MatchMap drawing={drawing} summit={summit} tz={tz} leftLabel={leftLabel} rightLabel={rightLabel} label={t("extMapLabel", { left: leftLabel, right: rightLabel, pairs: drawing.pairs.length })} />
        </Card>
        <div className="flex min-w-0 flex-col gap-4">
          <ul aria-label={t("extPlanCounts", { count: plan.counts.incoming })} className="grid grid-cols-3 gap-2 2xl:grid-cols-6">
            {tiles.map((x) => (
              <li key={x.key} className="rounded-lg border border-line bg-surface px-3 py-2">
                <span className="block truncate text-xs text-fg-muted">{x.label}</span>
                <span className={`type-figure block text-2xl tabular-nums ${x.value === 0 ? "text-fg-muted" : TONE_TEXT[x.tone]}`}>{formatNumber(x.value)}</span>
              </li>
            ))}
          </ul>
          <Card className="p-3">
            <MatchTimeline drawing={drawing} tz={tz} leftLabel={leftLabel} rightLabel={rightLabel} label={t("extTimelineLabel", { left: leftLabel, right: rightLabel, pairs: drawing.pairs.length })} />
          </Card>
        </div>
      </div>
      <PlanTable plan={plan} tz={tz} />
    </>
  );
}

const fmt = (v: number | null, digits: number) => (v == null ? "–" : formatNumber(v, { minimumFractionDigits: digits, maximumFractionDigits: digits }));

function PlanTable({ plan, tz }: { plan: ImportPlan; tz: string }) {
  const t = useT(pickerMessages);
  const rows = plan.events.slice(0, ROWS_SHOWN);
  return (
    <Card>
      <CardHeader title={t("extIncomingTitle")} description={plan.uri ? t("extIncomingFrom", { uri: plan.uri }) : undefined} />
      <div className="max-h-[36rem] overflow-auto">
        <table aria-label={t("extIncomingTitle")} className="w-full text-xs tabular-nums">
          <thead className="sticky top-0 bg-surface text-fg-muted">
            <tr className="border-b border-line text-start">
              <th scope="col" className="px-2 py-1.5 text-start font-medium">{t("colTime", { zone: zoneLabel(tz) })}</th>
              <th scope="col" className="px-2 py-1.5 text-end font-medium">{t("extColLat")}</th>
              <th scope="col" className="px-2 py-1.5 text-end font-medium">{t("extColLon")}</th>
              <th scope="col" className="px-2 py-1.5 text-end font-medium">{t("extColDepth")}</th>
              <th scope="col" className="px-2 py-1.5 text-end font-medium">{t("extColMagnitude")}</th>
              <th scope="col" className="px-2 py-1.5 text-start font-medium">{t("extColAction")}</th>
              <th scope="col" className="px-2 py-1.5 text-end font-medium">{t("extColDt")}</th>
              <th scope="col" className="px-2 py-1.5 text-end font-medium">{t("extColDistance")}</th>
              <th scope="col" className="px-2 py-1.5 text-end font-medium">{t("extColDmag")}</th>
              <th scope="col" className="px-2 py-1.5 text-start font-medium">{t("extColNote")}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((e, i) => (
              <tr key={i} className="border-b border-line last:border-0">
                <td className="whitespace-nowrap px-2 py-1 font-mono">{Date.parse(e.time) > 0 ? localTime(e.time, tz) : "–"}</td>
                <td className="px-2 py-1 text-end">{fmt(e.latitude, 4)}</td>
                <td className="px-2 py-1 text-end">{fmt(e.longitude, 4)}</td>
                <td className="px-2 py-1 text-end">{fmt(e.depth_km, 1)}</td>
                <td className="whitespace-nowrap px-2 py-1 text-end">{e.magnitude == null ? "–" : `${formatMagnitude(e.magnitude)} ${e.magnitude_type}`}</td>
                <td className="px-2 py-1"><Badge tone={ACTION_TONE[e.action]}>{t(`extAction_${e.action}`)}</Badge></td>
                <td className="px-2 py-1 text-end">{e.match ? fmt(e.match.dt_s, 1) : "–"}</td>
                <td className="px-2 py-1 text-end">{e.match ? fmt(e.match.distance_km, 1) : "–"}</td>
                <td className="px-2 py-1 text-end">{e.match ? fmt(e.match.dmag, 1) : "–"}</td>
                <td className="max-w-64 truncate px-2 py-1 text-fg-muted" title={e.reason || e.public_id}>{e.reason || e.public_id}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {plan.events.length > ROWS_SHOWN && <p className="border-t border-line px-3 py-2 text-xs text-fg-muted">{t("extRowsShown", { shown: ROWS_SHOWN, total: plan.events.length })}</p>}
    </Card>
  );
}
