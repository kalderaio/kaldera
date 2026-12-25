import { useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router";
import { clsx } from "clsx";
import { AlertTriangle, CheckCircle2, Copy, FileUp, XCircle } from "lucide-react";
import { useNotify } from "@openkaldera/app-sdk";
import { Button, Checkbox, Container, ErrorState, Field, Loading, PageHeader, Select, Textarea } from "@openkaldera/ui";
import { useContacts, useImport } from "../api/hooks";
import { CHANNEL_KINDS, CONSENT_SOURCES, type ChannelKind, type ConsentSource, type ImportResult } from "../api/schemas";
import { download, guessMapping, IMPORT_FIELDS, parseCsv, type ImportField } from "../model/csv";
import { Stepper } from "../shared/Stepper";
import { Figure } from "../shared/ui";
import { fmt, useBT } from "../text";
import { checkRows, SAMPLE_CSV } from "./importRows";

type Step = "upload" | "map" | "review" | "done";

export function ImportPage() {
  const t = useBT();
  const contacts = useContacts();
  const [step, setStep] = useState<Step>("upload");
  const [table, setTable] = useState<string[][]>([]);
  const [fileName, setFileName] = useState("");
  const [mapping, setMapping] = useState<(ImportField | "")[]>([]);
  const [result, setResult] = useState<ImportResult | null>(null);
  const header = table[0] ?? [];
  const body = table.slice(1);
  const load = (text: string, name: string) => {
    const rows = parseCsv(text);
    setTable(rows);
    setFileName(name);
    setMapping(guessMapping(rows[0] ?? []));
    if (rows.length > 1) setStep("map");
  };
  const steps = [
    { id: "upload", label: t("impStepUpload") },
    { id: "map", label: t("impStepMap") },
    { id: "review", label: t("impStepReview") },
    { id: "done", label: t("impStepDone") },
  ];
  return (
    <>
      <PageHeader
        title={t("importTitle")}
        description={t("importDescription")}
      />
      <Stepper steps={steps} current={step} />
      {contacts.isPending ? (
        <Loading />
      ) : contacts.isError ? (
        <ErrorState error={contacts.error} onRetry={() => contacts.refetch()} />
      ) : step === "upload" ? (
        <Upload onLoad={load} empty={table.length > 0 && body.length === 0} />
      ) : step === "map" ? (
        <MapColumns header={header} body={body} fileName={fileName} mapping={mapping} onMapping={setMapping} onBack={() => setStep("upload")} onNext={() => setStep("review")} />
      ) : step === "review" ? (
        <Review body={body} mapping={mapping} onBack={() => setStep("map")} onDone={(r) => (setResult(r), setStep("done"))} />
      ) : (
        <Done result={result!} onAgain={() => (setTable([]), setResult(null), setStep("upload"))} />
      )}
    </>
  );
}

function Upload({ onLoad, empty }: { onLoad: (text: string, name: string) => void; empty: boolean }) {
  const t = useBT();
  const input = useRef<HTMLInputElement>(null);
  const [paste, setPaste] = useState("");
  const [over, setOver] = useState(false);
  const read = (f: File) => f.text().then((text) => onLoad(text, f.name));
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Container title={t("impFileTitle")}>
        <div
          onDragOver={(e) => (e.preventDefault(), setOver(true))}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setOver(false);
            const f = e.dataTransfer.files[0];
            if (f) read(f);
          }}
          className={clsx("flex flex-col items-center gap-3 rounded-xl border-2 border-dashed px-6 py-10 text-center", over ? "border-accent bg-accent-soft" : "border-line")}
        >
          <FileUp aria-hidden className="size-8 text-fg-subtle" />
          <p className="text-sm text-fg">{t("impDrop")}</p>
          <Button variant="primary" onClick={() => input.current?.click()}>
            {t("impChoose")}
          </Button>
          <input
            ref={input}
            type="file"
            accept=".csv,text/csv,text/plain"
            aria-label={t("impChoose")}
            className="sr-only"
            tabIndex={-1}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) read(f);
              e.target.value = "";
            }}
          />
          <p className="text-xs text-fg-muted">{t("impFileHint")}</p>
          <Button size="sm" variant="link" onClick={() => download("contacts-sample.csv", SAMPLE_CSV)}>
            {t("impSample")}
          </Button>
        </div>
        {empty && (
          <p role="alert" className="mt-3 text-sm text-bad">
            {t("impEmpty")}
          </p>
        )}
      </Container>
      <Container title={t("impPasteTitle")}>
        <div className="flex flex-col gap-3">
          <Field label={t("impPasteLabel")} hint={t("impPasteHint")}>
            <Textarea rows={8} value={paste} onChange={(e) => setPaste(e.target.value)} className="font-mono text-xs" />
          </Field>
          <div>
            <Button disabled={!paste.trim()} onClick={() => onLoad(paste, t("impPasted"))}>
              {t("next")}
            </Button>
          </div>
        </div>
      </Container>
    </div>
  );
}

function MapColumns({
  header,
  body,
  fileName,
  mapping,
  onMapping,
  onBack,
  onNext,
}: {
  header: string[];
  body: string[][];
  fileName: string;
  mapping: (ImportField | "")[];
  onMapping: (m: (ImportField | "")[]) => void;
  onBack: () => void;
  onNext: () => void;
}) {
  const t = useBT();
  const hasName = mapping.includes("display_name");
  return (
    <Container title={t("impMapTitle", { file: fileName, count: body.length })} description={t("impMapDescription")} flush>
      <div className="overflow-x-auto">
        <table aria-label={t("impMapTitle", { file: fileName, count: body.length })} className="w-full border-collapse text-sm">
          <thead>
            <tr className="text-xs text-fg-muted">
              <th scope="col" className="border-b border-line px-5 py-2.5 text-start font-semibold">
                {t("impColumn")}
              </th>
              <th scope="col" className="border-b border-line px-5 py-2.5 text-start font-semibold">
                {t("impSampleValues")}
              </th>
              <th scope="col" className="border-b border-line px-5 py-2.5 text-start font-semibold">
                {t("impField")}
              </th>
            </tr>
          </thead>
          <tbody>
            {header.map((h, i) => (
              <tr key={i}>
                <td className="border-b border-line px-5 py-2.5 font-medium text-fg">{h || t("impUntitled", { n: i + 1 })}</td>
                <td className="max-w-xs truncate border-b border-line px-5 py-2.5 text-fg-muted">
                  {body
                    .slice(0, 3)
                    .map((r) => r[i])
                    .filter(Boolean)
                    .join(" · ")}
                </td>
                <td className="border-b border-line px-5 py-2.5">
                  <Select
                    width="auto"
                    aria-label={t("impFieldFor", { column: h || String(i + 1) })}
                    value={mapping[i] ?? ""}
                    onChange={(e) => onMapping(mapping.map((m, j) => (j === i ? (e.target.value as ImportField | "") : m === e.target.value && e.target.value ? "" : m)))}
                    options={[{ value: "", label: t("impIgnore") }, ...IMPORT_FIELDS.map((f) => ({ value: f, label: t(`if_${f}`) }))]}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
        <Button variant="ghost" onClick={onBack}>
          {t("back")}
        </Button>
        <div className="flex items-center gap-3">
          {!hasName && <span className="text-sm text-bad">{t("impNeedName")}</span>}
          <Button variant="primary" disabled={!hasName} onClick={onNext}>
            {t("next")}
          </Button>
        </div>
      </div>
    </Container>
  );
}

function Review({ body, mapping, onBack, onDone }: { body: string[][]; mapping: (ImportField | "")[]; onBack: () => void; onDone: (r: ImportResult) => void }) {
  const t = useBT();
  const notify = useNotify();
  const contacts = useContacts();
  const run = useImport();
  const [mode, setMode] = useState<"skip" | "update" | "create">("skip");
  const [consent, setConsent] = useState<ChannelKind[]>([]);
  const [source, setSource] = useState<ConsentSource>("written");
  const checks = useMemo(() => checkRows(body, mapping, contacts.data ?? []), [body, mapping, contacts.data]);
  const invalid = checks.filter((c) => c.problem);
  const dups = checks.filter((c) => !c.problem && (c.duplicateOf || c.repeatOf));
  const fresh = checks.length - invalid.length - dups.length;
  const send = checks.filter((c) => !c.problem);
  return (
    <div className="flex flex-col gap-6">
      <div className="grid grid-cols-2 gap-4 rounded-xl border border-line bg-surface p-5 shadow-card sm:grid-cols-4">
        <Figure label={t("impRows")} value={fmt.num(checks.length)} />
        <Figure label={t("impNew")} value={fmt.num(fresh)} tone="ok" />
        <Figure label={t("impDuplicates")} value={fmt.num(dups.length)} tone={dups.length ? "warn" : undefined} />
        <Figure label={t("impInvalid")} value={fmt.num(invalid.length)} tone={invalid.length ? "bad" : undefined} hint={invalid.length ? t("impInvalidHint") : undefined} />
      </div>
      <div className="grid gap-6 lg:grid-cols-2">
        <Container title={t("impDupTitle")}>
          <fieldset className="flex flex-col gap-2">
            <legend className="sr-only">{t("impDupTitle")}</legend>
            {(["skip", "update", "create"] as const).map((m) => (
              <label key={m} className="flex items-start gap-2 text-sm text-fg">
                <input type="radio" name="dup" className="mt-0.5 size-4 accent-accent" checked={mode === m} onChange={() => setMode(m)} />
                <span>
                  <span className="font-medium">{t(`impDup_${m}`)}</span>
                  <span className="block text-xs text-fg-muted">{t(`impDupHint_${m}`)}</span>
                </span>
              </label>
            ))}
          </fieldset>
        </Container>
        <Container title={t("impConsentTitle")} description={t("impConsentHint")}>
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              {CHANNEL_KINDS.map((ch) => (
                <Checkbox key={ch} checked={consent.includes(ch)} onChange={(v) => setConsent(v ? [...consent, ch] : consent.filter((x) => x !== ch))}>
                  {t(`ch_${ch}`)}
                </Checkbox>
              ))}
            </div>
            <Field label={t("fConsentSource")}>
              <Select value={source} disabled={!consent.length} onChange={(e) => setSource(e.target.value as ConsentSource)} options={CONSENT_SOURCES.filter((s) => !s.startsWith("keyword")).map((s) => ({ value: s, label: t(`src_${s}`) }))} />
            </Field>
          </div>
        </Container>
      </div>
      <Container title={t("impPreview")} flush>
        <div className="max-h-[28rem] overflow-auto">
          <table aria-label={t("impPreview")} className="w-full border-collapse text-sm">
            <thead className="sticky top-0 bg-surface">
              <tr className="text-xs text-fg-muted">
                {["impRow", "fName", "fOrganisation", "fPhones", "fEmails", "impResult"].map((k) => (
                  <th key={k} scope="col" className="border-b border-line px-4 py-2 text-start font-semibold">
                    {t(k as "impRow")}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {checks.map((c) => (
                <tr key={c.row} className={c.problem ? "bg-bad-soft/40" : undefined}>
                  <td className="border-b border-line px-4 py-2 tabular-nums text-fg-muted">{c.row}</td>
                  <td className="border-b border-line px-4 py-2 text-fg">{c.input.display_name || "—"}</td>
                  <td className="border-b border-line px-4 py-2 text-fg-muted">{c.input.organisation_name}</td>
                  <td className="border-b border-line px-4 py-2 font-mono text-xs">{c.input.phones.map((p) => p.number).join(", ")}</td>
                  <td className="border-b border-line px-4 py-2 text-xs">{c.input.emails.map((e) => e.address).join(", ")}</td>
                  <td className="border-b border-line px-4 py-2 text-xs">
                    {c.problem ? (
                      <span className="inline-flex items-center gap-1 text-bad">
                        <XCircle aria-hidden className="size-3.5" />
                        {t(`impProblem_${c.problem}`)}
                      </span>
                    ) : c.duplicateOf ? (
                      <span className="inline-flex items-center gap-1 text-warn">
                        <Copy aria-hidden className="size-3.5" />
                        {t("impDupOf", { name: c.duplicateOf.display_name })}
                      </span>
                    ) : c.repeatOf ? (
                      <span className="inline-flex items-center gap-1 text-warn">
                        <AlertTriangle aria-hidden className="size-3.5" />
                        {t("impRepeatOf", { row: c.repeatOf })}
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-ok">
                        <CheckCircle2 aria-hidden className="size-3.5" />
                        {t("impNewRow")}
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Container>
      {run.error && <ErrorState error={run.error} />}
      <div className="flex flex-wrap justify-between gap-3">
        <Button variant="ghost" onClick={onBack}>
          {t("back")}
        </Button>
        <Button
          variant="primary"
          disabled={send.length === 0}
          loading={run.isPending}
          onClick={() =>
            run.mutate(
              { contacts: send.map((c) => c.input), on_duplicate: mode, consent: { channels: consent, source } },
              {
                onSuccess: (r) => {
                  notify({ type: "success", header: t("impDoneToast", { created: r.created, updated: r.updated }) });
                  onDone({ ...r, errors: [...invalid.map((c) => ({ row: c.row, error: t(`impProblem_${c.problem!}`) })), ...r.errors] });
                },
              },
            )
          }
        >
          {t("impRun", { count: send.length })}
        </Button>
      </div>
    </div>
  );
}

function Done({ result, onAgain }: { result: ImportResult; onAgain: () => void }) {
  const t = useBT();
  const navigate = useNavigate();
  return (
    <Container title={t("impResultTitle")}>
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        <Figure label={t("impCreated")} value={fmt.num(result.created)} tone="ok" />
        <Figure label={t("impUpdated")} value={fmt.num(result.updated)} />
        <Figure label={t("impSkipped")} value={fmt.num(result.skipped)} />
        <Figure label={t("impErrors")} value={fmt.num(result.errors.length)} tone={result.errors.length ? "bad" : undefined} />
      </div>
      {result.errors.length > 0 && (
        <ul className="mt-4 flex flex-col gap-1 text-sm">
          {result.errors.map((e) => (
            <li key={e.row} className="text-bad">
              {t("impRowError", { row: e.row, error: e.error })}
            </li>
          ))}
        </ul>
      )}
      <div className="mt-5 flex flex-wrap gap-2">
        <Button variant="primary" onClick={() => navigate("/broadcast/contacts?sort=updated")}>
          {t("impSeeContacts")}
        </Button>
        <Button onClick={onAgain}>{t("impAgain")}</Button>
      </div>
    </Container>
  );
}
