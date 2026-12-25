import { useMemo, useState } from "react";
import { useT } from "@openkaldera/app-sdk";
import { apiErrorText, useSaveSettingsDoc, type SettingsEntry } from "@openkaldera/sdk";
import { createVolcano, hasGeo, updateVolcano, useRegistrySteps, type NetworkDocument } from "@openkaldera/registry";
import { Alert, Button, Field, Input, Select } from "@openkaldera/ui";
import { NEW_VOLCANO, SETTINGS_BASE, type VolcanoDoc } from "../api/volcanoSettings";
import { zones } from "../general/sections/DefaultsSection";
import { settingsMessages } from "../messages";
import { parseNumber, positionProblems } from "./model";
import { PositionFields } from "./PositionFields";
import type { Setup } from "./useSetup";

type Existing = { volcano: NetworkDocument["volcanoes"][number] | null; entry: SettingsEntry | undefined; doc: VolcanoDoc | undefined };

function browserZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

export function VolcanoStep({ setup, onDone }: { setup: Setup; onDone: () => void }) {
  return <VolcanoForm existing={setup} zone={setup.settings?.settings.defaults.time_zone} onDone={onDone} />;
}

/** Makes or corrects a volcano: its place in the registry, and the settings its monitoring follows. */
export function VolcanoForm({ existing: { volcano, entry, doc }, zone, onDone }: { existing: Existing; zone?: string; onDone: (id: string) => void }) {
  const t = useT(settingsMessages);
  const placed = volcano && hasGeo(volcano.placement) ? volcano.placement : null;
  const [name, setName] = useState(volcano?.display_name ?? "");
  const [at, setAt] = useState({ lat: placed ? String(placed.lat) : "", lon: placed ? String(placed.lon) : "", elevation: placed ? String(volcano?.placement.elevation_m ?? "") : "" });
  const [tz, setTz] = useState(doc?.timezone || zone || browserZone());
  const list = useMemo(() => zones(tz), [tz]);
  const saveDoc = useSaveSettingsDoc(SETTINGS_BASE);

  const save = useRegistrySteps(async () => {
    const place = { display_name: name.trim(), lat: parseNumber(at.lat), lon: parseNumber(at.lon), elevation_m: parseNumber(at.elevation) };
    let id = volcano?.id;
    if (id) await updateVolcano(id, place);
    else id = (await createVolcano(place)).id;
    const base: VolcanoDoc = doc ?? NEW_VOLCANO;
    const summit = { lat: place.lat, lon: place.lon, elevation_m: place.elevation_m };
    await saveDoc.mutateAsync({ scope: id, version: entry?.version ?? 0, doc: { ...base, display_name: place.display_name, timezone: tz, location: { ...base.location, summit } }, note: t("setupNote") });
    return id;
  });

  const problems = positionProblems(at);
  const ready = !!name.trim() && Object.keys(problems).length === 0;
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) save.mutate(undefined, { onSuccess: onDone });
      }}
    >
      <div className="grid max-w-3xl gap-4 sm:grid-cols-2">
        <Field label={t("setupVolcanoName")}>
          <Input value={name} maxLength={80} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label={t("timeZoneOf")} hint={t("setupVolcanoZoneHint")}>
          <Select value={tz} onChange={(e) => setTz(e.target.value)} options={list.map((z) => ({ value: z, label: z }))} />
        </Field>
      </div>
      <PositionFields value={at} onChange={(p) => setAt((v) => ({ ...v, ...p }))} problems={problems} mapLabel={t("setupSummitMap")} />
      {save.isError && <Alert type="error" header={t("setupFailed")}>{apiErrorText(save.error)}</Alert>}
      <div>
        <Button type="submit" variant="primary" disabled={!ready} disabledReason={ready ? undefined : t("setupNeedVolcano")} loading={save.isPending}>
          {t("setupSaveContinue")}
        </Button>
      </div>
    </form>
  );
}
