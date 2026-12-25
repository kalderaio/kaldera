import { useState } from "react";
import { Link } from "react-router";
import { useNotify } from "@openkaldera/app-sdk";
import { Button, Field, Input } from "@openkaldera/ui";
import { useImportHotspots } from "../api/client";
import type { ImportResult } from "../api/schemas";
import { ThermalPage, useThermalPermissions, useTT } from "../shared/frame";
import { Panel } from "../shared/ui";

export function ImportPage() {
  const t = useTT();
  const perms = useThermalPermissions();
  const run = useImportHotspots();
  const notify = useNotify();
  const [file, setFile] = useState<File | null>(null);
  const [checked, setChecked] = useState<{ file: File; result: ImportResult } | null>(null);
  const fresh = checked && checked.file === file ? checked.result : null;
  const go = (dryRun: boolean) => {
    if (!file) return;
    run.mutate({ file, filename: file.name, dryRun }, {
      onSuccess: (r) => {
        if (dryRun) setChecked({ file, result: r });
        else {
          notify({ type: "success", header: t("importedHotspots", { n: r.inserted }) });
          setChecked(null);
          setFile(null);
        }
      },
    });
  };
  const body = !perms.can("thermal.hotspots.import") ? <p className="text-sm text-fg-muted">{t("importNoRight")}</p> : (
    <div className="flex flex-col gap-5">
      <Panel id="th-firms" title={t("firmsTitle")}>
        <div className="flex flex-col gap-4">
          <p className="text-sm text-fg-muted">{t("firmsBody")}</p>
          <Field label={t("csvFile")} hint={t("csvFileHint")}>
            <Input type="file" accept=".csv,.txt,text/csv" onChange={(e) => { setFile(e.target.files?.[0] ?? null); run.reset(); }} />
          </Field>
          {run.error && <p role="alert" className="rounded-md bg-bad-soft px-3 py-2 text-sm text-bad">{run.error.message}</p>}
          {fresh && <Summary r={fresh} />}
          <div className="flex flex-wrap justify-end gap-2">
            <Button onClick={() => go(true)} disabled={!file} loading={run.isPending && run.variables?.dryRun}>{t("dryRun")}</Button>
            <Button variant="primary" onClick={() => go(false)} disabled={!fresh || fresh.matched === 0} loading={run.isPending && !run.variables?.dryRun}>{t("commitImport")}</Button>
          </div>
          {!fresh && <p className="text-xs text-fg-muted">{t("dryRunFirst")}</p>}
        </div>
      </Panel>
      <Panel id="th-insar-where" title={t("insarWhereTitle")}>
        <p className="text-sm text-fg-muted">{t("insarWhereBody")}</p>
        <p className="mt-2 text-sm"><Link to="/deformation/insar" className="text-link hover:underline">{t("openInsar")}</Link></p>
      </Panel>
    </div>
  );
  return <ThermalPage title={t("importTitle")} description={t("importDescription")} needsVolcano={false}>{body}</ThermalPage>;
}

function Summary({ r }: { r: ImportResult }) {
  const t = useTT();
  const per = Object.entries(r.by_volcano);
  return (
    <div aria-live="polite" className="flex flex-col gap-2 rounded-lg border border-line bg-surface-2 p-3">
      <p className="text-sm text-fg">{t("dryRunSummary", { rows: r.rows, matched: r.matched, bad: r.rejected })}</p>
      {per.length > 0 && <p className="text-sm text-fg-muted">{per.map(([v, n]) => `${v}: ${n}`).join(" · ")}</p>}
      {r.matched === 0 && <p className="text-sm text-warn">{t("noneMatched")}</p>}
      {r.errors.length > 0 && (
        <ul className="max-h-40 overflow-auto rounded-md bg-bad-soft px-3 py-2 text-sm text-bad">
          {r.errors.map((e) => <li key={e}>{e}</li>)}
        </ul>
      )}
    </div>
  );
}
