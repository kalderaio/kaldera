import { useMemo } from "react";
import { LOCALES, useT } from "@openkaldera/app-sdk";
import { apiErrorText } from "@openkaldera/sdk";
import { Alert, Button, Field, inputClass, Loading, Select } from "@openkaldera/ui";
import { zones } from "../general/sections/DefaultsSection";
import { TextField } from "../general/sections/TextField";
import { useSettingsDraft } from "../general/useSettingsDraft";
import { settingsMessages } from "../messages";

export function ObservatoryStep({ onDone }: { onDone: () => void }) {
  const t = useT(settingsMessages);
  const d = useSettingsDraft();
  const zone = d.draft?.defaults.time_zone ?? "";
  const list = useMemo(() => zones(zone), [zone]);
  if (!d.draft) return <Loading label={t("loading")} />;
  const { observatory, defaults } = d.draft;
  const ready = !!observatory.name.trim();
  return (
    <form
      className="grid max-w-3xl gap-4 sm:grid-cols-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (!ready) return;
        void d.submit().then((saved) => saved && onDone());
      }}
    >
      <div className="sm:col-span-2">
        <TextField label={t("observatoryName")} hint={t("observatoryNameHint")} value={observatory.name} max={80} onChange={(v) => d.set("observatory", { name: v })} />
      </div>
      <TextField label={t("observatoryShort")} hint={t("observatoryShortHint")} value={observatory.short_name} max={24} onChange={(v) => d.set("observatory", { short_name: v })} />
      <Field label={t("language")}>
        <select className={inputClass} value={defaults.language} onChange={(e) => d.set("defaults", { language: e.target.value })}>
          <option value="">{t("languageBrowser")}</option>
          {LOCALES.map((l) => (
            <option key={l.code} value={l.code}>{l.label}</option>
          ))}
        </select>
      </Field>
      <div className="sm:col-span-2">
        <Field label={t("timeZone")} hint={t("timeZoneHint")}>
          <Select value={zone} onChange={(e) => d.set("defaults", { time_zone: e.target.value })} options={[{ value: "", label: t("timeZoneBrowser") }, ...list.map((z) => ({ value: z, label: z }))]} />
        </Field>
      </div>
      {(d.error || d.conflict) && (
        <div className="sm:col-span-2">
          <Alert type="error" header={t("errorSave")} action={d.conflict ? <Button type="button" size="sm" onClick={d.loadTheirs}>{t("conflictLoad")}</Button> : undefined}>
            {d.conflict ? t("setupConflict", { who: d.conflict.updated_by }) : apiErrorText(d.error)}
          </Alert>
        </div>
      )}
      <div className="sm:col-span-2">
        <Button type="submit" variant="primary" disabled={!ready} disabledReason={ready ? undefined : t("setupNeedObservatory")} loading={d.saving}>
          {t("setupSaveContinue")}
        </Button>
      </div>
    </form>
  );
}
