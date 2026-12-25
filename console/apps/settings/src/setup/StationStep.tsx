import { useState, type ReactNode } from "react";
import { Link } from "react-router";
import { useT } from "@openkaldera/app-sdk";
import { apiErrorText } from "@openkaldera/sdk";
import { addInventoryStation, createNetwork, createSite, hasGeo, isRetired, updateNetwork, useRegistrySteps } from "@openkaldera/registry";
import { Alert, Button, Field, Input } from "@openkaldera/ui";
import { settingsMessages } from "../messages";
import { inventoryStation, parseNumber, stationProblems, type StationForm as Form } from "./model";
import { PositionFields } from "./PositionFields";
import type { Setup } from "./useSetup";

export function StationStep({ setup, onDone }: { setup: Setup; onDone: (code: string) => void }) {
  const t = useT(settingsMessages);
  const [adding, setAdding] = useState(false);
  if (setup.stations.length === 0 || adding) return <StationForm setup={setup} onDone={onDone} cancel={adding && <Button type="button" variant="ghost" onClick={() => setAdding(false)}>{t("cancel")}</Button>} />;
  return (
    <div className="flex flex-col items-start gap-3">
      <p className="text-sm text-fg">{t("setupStationMade", { stations: setup.stations.map((s) => `${s.network}.${s.code}`).join(", ") })}</p>
      <Button size="sm" onClick={() => setAdding(true)}>{t("setupStationAnother")}</Button>
    </div>
  );
}

function StationForm({ setup, onDone, cancel }: { setup: Setup; onDone: (code: string) => void; cancel: ReactNode }) {
  const t = useT(settingsMessages);
  const { network: doc, volcano } = setup;
  // A station whose channels were never written: an earlier attempt stopped half-way.
  const complete = new Set(setup.stations.map((s) => s.code));
  const started = doc?.sites.find((s) => !complete.has(s.code ?? "") && s.kind === "station" && !isRetired(s) && volcano && s.monitors.includes(volcano.id));
  const placed = started && hasGeo(started.placement) ? started.placement : null;
  const [f, setF] = useState<Form>({
    network: started?.network_code ?? doc?.networks[0]?.code ?? "",
    code: started?.code ?? "",
    name: started?.display_name ?? "",
    lat: placed ? String(placed.lat) : "",
    lon: placed ? String(placed.lon) : "",
    elevation: placed ? String(started?.placement.elevation_m ?? "") : "",
    location: "00",
    channels: "HHZ, HHN, HHE",
    rate: "100",
    gain: "",
    since: new Date().toISOString().slice(0, 10),
  });
  const set = (p: Partial<Form>) => setF((v) => ({ ...v, ...p }));

  // Each write is skipped when an earlier attempt already made it, so a failure half-way is repaired by trying again.
  const save = useRegistrySteps(async () => {
    if (!doc || !volcano) return;
    const net = doc.networks.find((n) => n.code === f.network);
    if (!net) await createNetwork({ code: f.network, display_name: f.network, volcano_ids: [volcano.id] });
    else if (!net.volcano_ids.includes(volcano.id)) await updateNetwork(net.id, { volcano_ids: [...net.volcano_ids, volcano.id] });
    if (!doc.sites.some((s) => s.kind === "station" && s.code === f.code && !isRetired(s)))
      await createSite({
        kind: "station",
        display_name: f.name.trim(),
        code: f.code,
        network_code: f.network,
        roles: ["instrument-host"],
        owner_unit_id: doc.units[0]?.id,
        monitors: [volcano.id],
        lat: parseNumber(f.lat),
        lon: parseNumber(f.lon),
        elevation_m: parseNumber(f.elevation),
        classification: "restricted",
      });
    await addInventoryStation(f.network, inventoryStation(f), t("setupNote"));
  });

  const problems = stationProblems(f);
  const taken = doc?.sites.some((s) => s.kind === "station" && s.code === f.code && !isRetired(s) && (complete.has(f.code) || (!!volcano && !s.monitors.includes(volcano.id))));
  const ready = Object.keys(problems).length === 0 && !taken;
  const error = (k: keyof Form) => (f[k] && problems[k] ? t(problems[k]) : null);
  const text = (k: keyof Form, label: string, hint: string, props: { upper?: boolean; max?: number; type?: string } = {}) => (
    <Field label={label} hint={hint} error={k === "code" && taken ? t("setupStationTaken") : error(k)}>
      <Input type={props.type} value={f[k]} maxLength={props.max} invalid={!!error(k)} onChange={(e) => set({ [k]: props.upper ? e.target.value.toUpperCase() : e.target.value })} />
    </Field>
  );
  return (
    <form
      className="flex flex-col gap-5"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) save.mutate(undefined, { onSuccess: () => onDone(f.code) });
      }}
    >
      <div className="grid gap-4 sm:grid-cols-3">
        {text("network", t("setupNetwork"), t("setupNetworkHint"), { upper: true, max: 2 })}
        {text("code", t("setupStationCode"), t("setupStationCodeHint"), { upper: true, max: 5 })}
        {text("name", t("setupStationName"), t("setupStationNameHint"), { max: 80 })}
      </div>
      <PositionFields value={f} onChange={set} problems={problems as never} mapLabel={t("setupStationMap")} near={volcano && hasGeo(volcano.placement) ? { lat: volcano.placement.lat, lon: volcano.placement.lon, name: volcano.display_name } : undefined} />
      <fieldset>
        <legend className="type-subheading mb-3 text-fg">{t("setupChannels")}</legend>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {text("channels", t("setupChannelCodes"), t("setupChannelCodesHint"), { upper: true })}
          {text("location", t("setupLocation"), t("setupLocationHint"), { upper: true, max: 2 })}
          {text("rate", t("setupRate"), t("setupRateHint"))}
          {text("gain", t("setupGain"), t("setupGainHint"))}
          {text("since", t("setupSince"), t("setupSinceHint"), { type: "date" })}
        </div>
        <p className="mt-3 text-xs text-fg-muted">
          {t("setupImportInstead")}{" "}
          <Link to="/stations/inventory" className="text-link hover:underline">{t("setupImportLink")}</Link>
        </p>
      </fieldset>
      {save.isError && <Alert type="error" header={t("setupFailed")}>{apiErrorText(save.error)}</Alert>}
      <div className="flex gap-2">
        <Button type="submit" variant="primary" disabled={!ready} disabledReason={ready ? undefined : t("setupNeedStation")} loading={save.isPending}>
          {t("setupSaveContinue")}
        </Button>
        {cancel}
      </div>
    </form>
  );
}
