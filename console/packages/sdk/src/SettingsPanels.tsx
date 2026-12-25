import { useState, type ChangeEvent } from "react";
import { Download, History, Save, Upload } from "lucide-react";
import { useT } from "@openkaldera/i18n";
import { Badge, Button, Dialog, ErrorState, Field, Flashbar, Input, Loading } from "@openkaldera/ui";
import { formatDateTime } from "./format";
import { sdkMessages } from "./messages";
import { downloadSettings, importSettings, useImportSettingsDoc, useRollbackSettingsDoc, useSettingsDocHistory, type SettingsDiff } from "./settingsDocs";

export type SettingsNotice = { type: "success" | "error"; header: string; content?: string };

const show = (v: unknown) => (v === undefined || v === null ? "–" : typeof v === "object" ? JSON.stringify(v) : String(v));

/** Export and Import (with a dry-run diff before anything is written) for one service's settings. */
export function SettingsTransfer({
  base,
  filename,
  canImport,
  importReason,
  onNotice,
}: {
  base: string;
  filename: string;
  canImport: boolean;
  importReason?: string;
  onNotice: (n: SettingsNotice) => void;
}) {
  const t = useT(sdkMessages);
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button onClick={() => downloadSettings(base, filename).catch((e: Error) => onNotice({ type: "error", header: t("settingsExportFailed"), content: e.message }))}>
        <Download aria-hidden className="size-4" />
        {t("settingsExport")}
      </Button>
      <Button onClick={() => setOpen(true)} disabled={!canImport} disabledReason={canImport ? undefined : importReason}>
        <Upload aria-hidden className="size-4" />
        {t("settingsImport")}
      </Button>
      {open && <ImportDialog base={base} onClose={() => setOpen(false)} onNotice={onNotice} />}
    </>
  );
}

function ImportDialog({ base, onClose, onNotice }: { base: string; onClose: () => void; onNotice: (n: SettingsNotice) => void }) {
  const t = useT(sdkMessages);
  const [body, setBody] = useState<string | null>(null);
  const [diff, setDiff] = useState<SettingsDiff | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const apply = useImportSettingsDoc(base);
  const changed = diff?.scopes.filter((s) => s.status !== "unchanged") ?? [];
  const onFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    setDiff(null);
    setError(null);
    setBody(f ? await f.text() : null);
  };
  const check = async () => {
    if (!body) return;
    setChecking(true);
    setError(null);
    try {
      setDiff(await importSettings(base, body, true));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setChecking(false);
    }
  };
  return (
    <Dialog
      open
      size="xl"
      title={t("settingsImportTitle")}
      description={t("settingsImportHint")}
      onClose={onClose}
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            {t("settingsCancel")}
          </Button>
          {diff ? (
            <Button
              variant="primary"
              loading={apply.isPending}
              disabled={changed.length === 0}
              disabledReason={changed.length === 0 ? t("settingsNothing") : undefined}
              onClick={() =>
                body &&
                apply.mutate(body, {
                  onSuccess: () => (onNotice({ type: "success", header: t("settingsApplied", { count: changed.length }) }), onClose()),
                  onError: (e) => setError(e.message),
                })
              }
            >
              {t("settingsApply", { count: changed.length })}
            </Button>
          ) : (
            <Button variant="primary" loading={checking} disabled={!body} disabledReason={body ? undefined : t("settingsChooseFile")} onClick={() => void check()}>
              {t("settingsCheck")}
            </Button>
          )}
        </div>
      }
    >
      <Field label={t("settingsFile")}>
        <Input type="file" accept=".json,application/json" onChange={(e) => void onFile(e)} />
      </Field>
      {error && (
        <div className="mt-4">
          <Flashbar tone="bad" title={t("settingsImportFailed")}>
            {error}
          </Flashbar>
        </div>
      )}
      {diff && (
        <ul className="mt-4 flex flex-col gap-3">
          {diff.scopes.map((s) => (
            <li key={s.scope}>
              <div className="flex items-center gap-2 text-sm font-semibold">
                <span className="font-mono">{s.scope}</span>
                <Badge tone={s.status === "unchanged" ? "neutral" : s.status === "added" ? "ok" : "warn"}>{t(`settingsStatus_${s.status}`)}</Badge>
              </div>
              {s.changes.length > 0 && (
                <ul className="mt-1 flex flex-col gap-0.5 font-mono text-xs">
                  {s.changes.slice(0, 40).map((c) => (
                    <li key={c.path} className="break-all">
                      <span className="text-fg-muted">{c.path}</span> {show(c.old)} → <span className="text-fg">{show(c.new)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}

/** A History button that opens a scope's versions with Restore. */
export function SettingsHistoryButton({
  base,
  scope,
  label,
  current,
  canRollback,
  onNotice,
}: {
  base: string;
  scope: string;
  label?: string;
  current: number;
  canRollback: boolean;
  onNotice: (n: SettingsNotice) => void;
}) {
  const t = useT(sdkMessages);
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>
        <History aria-hidden className="size-4" />
        {t("settingsHistory")}
      </Button>
      {open && <HistoryDialog base={base} scope={scope} label={label ?? scope} current={current} canRollback={canRollback} onNotice={onNotice} onClose={() => setOpen(false)} />}
    </>
  );
}

function HistoryDialog({
  base,
  scope,
  label,
  current,
  canRollback,
  onNotice,
  onClose,
}: {
  base: string;
  scope: string;
  label: string;
  current: number;
  canRollback: boolean;
  onNotice: (n: SettingsNotice) => void;
  onClose: () => void;
}) {
  const t = useT(sdkMessages);
  const q = useSettingsDocHistory(base, scope);
  const rollback = useRollbackSettingsDoc(base);
  return (
    <Dialog open title={t("settingsHistoryTitle", { scope: label })} description={t("settingsHistoryHint")} onClose={onClose}>
      {q.isPending ? (
        <Loading />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : (
        <ol className="flex flex-col divide-y divide-line">
          {q.data.versions.map((v) => (
            <li key={v.version} className="flex items-center justify-between gap-3 py-2 text-sm">
              <div className="min-w-0">
                <div className="font-medium">
                  {t("settingsVersion", { version: v.version })}
                  {v.doc === null && <span className="ml-2 text-fg-muted">{t("settingsRemovedVersion")}</span>}
                </div>
                <div className="text-fg-muted">{t("settingsVersionWho", { who: v.updated_by, when: formatDateTime(v.updated_at), note: v.note ? ` · ${v.note}` : "" })}</div>
              </div>
              {v.version === current ? (
                <Badge tone="ok">{t("settingsCurrent")}</Badge>
              ) : (
                canRollback &&
                v.doc !== null && (
                  <Button
                    size="sm"
                    loading={rollback.isPending && rollback.variables?.to === v.version}
                    onClick={() =>
                      rollback.mutate(
                        { scope, to: v.version, version: current },
                        {
                          onSuccess: () => (onNotice({ type: "success", header: t("settingsRestored", { version: v.version }) }), onClose()),
                          onError: (e) => onNotice({ type: "error", header: t("settingsRestoreFailed"), content: e.message }),
                        },
                      )
                    }
                  >
                    {t("settingsRestore")}
                  </Button>
                )
              )}
            </li>
          ))}
        </ol>
      )}
    </Dialog>
  );
}

/** The bar under an edited document: how many changes, why, Save and Discard. */
export function SettingsSaveBar({
  changes,
  saving,
  can,
  reason,
  onSave,
  onReset,
}: {
  changes: number;
  saving: boolean;
  can: boolean;
  reason?: string;
  onSave: (note: string) => void;
  onReset: () => void;
}) {
  const t = useT(sdkMessages);
  const [note, setNote] = useState("");
  if (changes === 0) return null;
  return (
    <div className="sticky bottom-0 z-10 -mx-1 mt-4 flex flex-wrap items-end gap-3 rounded-lg border border-line bg-surface px-4 py-3 shadow-card">
      <span className="text-sm font-medium text-warn">{t("settingsUnsaved", { count: changes })}</span>
      <div className="min-w-48 flex-1">
        <Field label={t("settingsNote")}>
          <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
        </Field>
      </div>
      <Button variant="ghost" onClick={onReset}>
        {t("settingsReset")}
      </Button>
      <Button variant="primary" loading={saving} disabled={!can} disabledReason={can ? undefined : reason} onClick={() => (onSave(note), setNote(""))}>
        <Save aria-hidden className="size-4" />
        {t("settingsSave")}
      </Button>
    </div>
  );
}
