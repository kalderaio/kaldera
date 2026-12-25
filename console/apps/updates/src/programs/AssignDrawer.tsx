import { useId, useState, type FormEvent } from "react";
import { X } from "lucide-react";
import { useAssignProgram, type FleetStation, type Program } from "@kalderaio/sdk";
import { FormDialog } from "@kalderaio/registry";
import { Button, Field, Flashbar, inputClass, IconButton } from "@kalderaio/ui";
import { CONFIG_MAX_KEYS, configEnvName, validateConfig, versionsForPlatform, type ConfigRow } from "../model";
import { useUpdatesT } from "../text";

/** Assign a program to a station, or (with fixed) change the version and configuration it runs there. */
export function AssignDrawer({ program: p, stations, fixed, onClose }: { program: Program; stations: FleetStation[]; fixed?: { station: string; version: string }; onClose: () => void }) {
  const t = useUpdatesT();
  const assign = useAssignProgram();
  const [station, setStation] = useState(fixed?.station ?? "");
  const [picked, setVersion] = useState(fixed?.version ?? "");
  const [rows, setRows] = useState<ConfigRow[]>([{ key: "", value: "" }]);
  const [tried, setTried] = useState(false);
  const ids = useId();

  const candidates = [...stations].filter((s) => !p.stations.includes(s.station_id)).sort((a, b) => a.station_id.localeCompare(b.station_id));
  const platform = stations.find((s) => s.station_id === station)?.platform ?? "";
  const versions = station ? versionsForPlatform(p, platform) : [];
  const version = versions.includes(picked) ? picked : "";
  const check = validateConfig(rows);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (!station || !version || !check.config) return;
    assign.mutate({ station, name: p.id, version, config: check.config }, { onSuccess: onClose });
  };
  const setRow = (i: number, row: Partial<ConfigRow>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...row } : r)));

  return (
    <FormDialog
      open
      panel
      title={fixed ? t("changeTitle", { program: p.id, station: fixed.station }) : t("assignTitle", { program: p.id })}
      description={t("assignDescription")}
      onClose={onClose}
      onSubmit={submit}
      pending={assign.isPending}
      error={assign.error}
      submitLabel={fixed ? t("changeSubmit") : t("assignSubmit")}
    >
      {fixed ? (
        <p className="text-sm text-fg">
          {t("assignOnStation", { station: fixed.station, platform: platform || t("noPlatform") })}
        </p>
      ) : (
        <Field label={t("fieldStation")} hint={candidates.length ? t("fieldStationHint") : t("assignNoCandidates", { program: p.id })}>
          <select className={inputClass} value={station} required onChange={(e) => setStation(e.target.value)}>
            <option value="">{t("chooseStation")}</option>
            {candidates.map((s) => (
              <option key={s.station_id} value={s.station_id}>
                {t("stationPlatformOption", { station: s.station_id, platform: s.platform || t("noPlatform") })}
              </option>
            ))}
          </select>
        </Field>
      )}

      {station && versions.length === 0 ? (
        <Flashbar tone="warn" title={platform ? t("noVersionForPlatform", { program: p.id, platform }) : t("noVersionUnknownPlatform", { program: p.id })}>
          {t("noVersionBody")}
        </Flashbar>
      ) : (
        <Field label={t("fieldVersion")} hint={t("assignVersionHint")}>
          <select className={inputClass} value={version} required disabled={!station} onChange={(e) => setVersion(e.target.value)}>
            <option value="">{t("chooseVersion")}</option>
            {versions.map((v) => (
              <option key={v} value={v}>
                {v}
              </option>
            ))}
          </select>
        </Field>
      )}

      <fieldset className="flex flex-col gap-2">
        <legend className="text-xs font-medium text-fg">{t("configLabel")}</legend>
        <p className="text-xs text-fg-muted">{t("configHint", { max: CONFIG_MAX_KEYS })}</p>
        {fixed && <Flashbar tone="info" title={t("configReplaces")} />}
        <ol className="flex flex-col gap-3">
          {rows.map((r, i) => {
            const err = check.errors[i];
            const errId = `${ids}-err-${i}`;
            return (
              <li key={i} className="flex flex-col gap-1">
                <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_auto] items-center gap-2">
                  <input
                    className={`${inputClass} font-mono uppercase`}
                    value={r.key}
                    aria-label={t("configKey", { n: i + 1 })}
                    aria-invalid={!!err && err !== "valueTooLong" && (tried || r.key !== "")}
                    aria-describedby={err ? errId : undefined}
                    placeholder={t("configKeyPlaceholder")}
                    maxLength={64}
                    onChange={(e) => setRow(i, { key: e.target.value.toUpperCase() })}
                  />
                  <input
                    className={`${inputClass} font-mono`}
                    value={r.value}
                    aria-label={t("configValue", { n: i + 1 })}
                    aria-invalid={err === "valueTooLong"}
                    placeholder={t("configValuePlaceholder")}
                    onChange={(e) => setRow(i, { value: e.target.value })}
                  />
                  <IconButton variant="ghost" icon={X} label={t("configRemove", { n: i + 1 })} onClick={() => setRows((rs) => (rs.length > 1 ? rs.filter((_, j) => j !== i) : [{ key: "", value: "" }]))} />
                </div>
                {r.key && !err && <code className="text-xs text-fg-muted">{t("configEnv", { name: configEnvName(r.key) })}</code>}
                {err && (tried || r.key !== "" || err === "valueTooLong") && (
                  <p id={errId} className="text-xs text-bad">
                    {t(`configError_${err}`)}
                  </p>
                )}
              </li>
            );
          })}
        </ol>
        {check.tooMany && <Flashbar tone="bad" title={t("configTooMany", { max: CONFIG_MAX_KEYS })} />}
        <div>
          <Button size="sm" disabled={rows.length >= CONFIG_MAX_KEYS} onClick={() => setRows((rs) => [...rs, { key: "", value: "" }])}>
            {t("configAdd")}
          </Button>
        </div>
      </fieldset>
    </FormDialog>
  );
}
