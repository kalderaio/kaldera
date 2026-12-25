import { useState, type FormEvent, type ReactNode } from "react";
import { format, useT } from "@kalderaio/i18n";
import { Checkbox, Field, inputClass } from "@kalderaio/ui";
import { acquisitionPatch, acquisitionProblems, edgeComputers, isLegacyMethod, isPlatformMethod, methodLabel, outputLabel, protocolLabel, acquisitionStateLabel, osLabel, suggestedLinks } from "./acquisition";
import { createAcquisition, updateAcquisition, useRegistryWrite, type AcquisitionInput } from "./api";
import { FormDialog } from "./forms";
import { registryMessages } from "./messages";
import { ACQUISITION_METHODS, ACQUISITION_OUTPUTS, ACQUISITION_PROTOCOLS, ACQUISITION_STATES, type Acquisition, type NetworkDocument } from "./schema";
import { siteLabel, siteLocation } from "./sites";

/** "ST01 ↔ Pos Alpha · Radio" */
function linkName(doc: NetworkDocument, l: NetworkDocument["links"][number]) {
  const name = (id: string) => {
    const s = doc.sites.find((x) => x.id === id);
    return s ? siteLabel(s) : id;
  };
  return format(registryMessages, "acqLinkOption", { from: name(l.from_site_id), to: name(l.to_site_id), kind: format(registryMessages, `linkKind.${l.kind}` as never) });
}

/**
 * Record or edit an acquisition: which computer reads which instruments, how, over which links and where the data
 * goes. Legacy scripts are recorded too, so they can be found and migrated. `registerComputer` is shown when there
 * is no computer to choose (a link to the Assets app).
 */
export function AcquisitionDialog({
  open,
  onClose,
  doc,
  acquisition,
  registerComputer,
  onSaved,
}: {
  open: boolean;
  onClose: () => void;
  doc: NetworkDocument;
  acquisition?: Acquisition;
  registerComputer?: ReactNode;
  onSaved?: () => void;
}) {
  const t = useT(registryMessages);
  const a = acquisition;
  const [name, setName] = useState(a?.display_name ?? "");
  const [instruments, setInstruments] = useState<string[]>(a?.instrument_ids ?? []);
  const [host, setHost] = useState(a?.host_asset_id ?? "");
  const [method, setMethod] = useState(a?.method ?? "agent-driver");
  const [station, setStation] = useState(a?.station_code ?? "");
  const [protocol, setProtocol] = useState(a?.protocol ?? "modbus-tcp");
  const [endpoint, setEndpoint] = useState(a?.endpoint ?? "");
  const [links, setLinks] = useState<string[]>(a?.link_ids ?? []);
  const [output, setOutput] = useState(a?.output ?? "platform");
  const [outputDetail, setOutputDetail] = useState(a?.output_detail ?? "");
  const [software, setSoftware] = useState(a?.software ?? "");
  const [state, setState] = useState(a?.state ?? "planned");
  const [notes, setNotes] = useState(a?.notes ?? "");
  const [problems, setProblems] = useState<string[]>([]);

  const legacy = isLegacyMethod(method);
  const input: AcquisitionInput = {
    display_name: name.trim(),
    instrument_ids: instruments,
    host_asset_id: host,
    method,
    station_code: station,
    protocol,
    endpoint: endpoint.trim(),
    link_ids: links,
    output,
    output_detail: output === "platform" ? "" : outputDetail.trim(),
    software: software.trim(),
    state,
    notes: notes.trim(),
  };
  const write = useRegistryWrite(() => (a ? updateAcquisition(a.id, acquisitionPatch(a, input)) : createAcquisition(input)));

  const computers = edgeComputers(doc);
  const stationCodes = [...new Set(doc.sites.filter((s) => s.kind === "station" && s.code).map((s) => s.code))].sort();
  if (station && !stationCodes.includes(station)) stationCodes.unshift(station);
  const bySite = new Map<string, NetworkDocument["instruments"]>();
  for (const i of doc.instruments) bySite.set(i.site_id, [...(bySite.get(i.site_id) ?? []), i]);
  const siteGroups = [...bySite].map(([id, list]) => ({ id, label: siteLocation(doc, id), list })).sort((x, y) => x.label.localeCompare(y.label));
  const suggested = new Set(suggestedLinks(doc, instruments, host));
  const nearLinks = doc.links.filter((l) => suggested.has(l.id) || links.includes(l.id));
  const otherLinks = doc.links.filter((l) => !suggested.has(l.id) && !links.includes(l.id));

  const toggle = (list: string[], set: (v: string[]) => void, id: string, on: boolean) => set(on ? [...list, id] : list.filter((x) => x !== id));

  const changeMethod = (m: string) => {
    setMethod(m);
    if (isPlatformMethod(m)) setOutput("platform");
    if (m === "gateway") setProtocol("scream");
    if (isLegacyMethod(m) && (state === "managed" || state === "planned")) setState("legacy");
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const p = acquisitionProblems(input);
    setProblems(p);
    if (p.length) return;
    write.mutate(undefined, {
      onSuccess: () => {
        onClose();
        onSaved?.();
      },
    });
  };
  const has = (k: string) => problems.includes(k);
  const err = (k: string) => (has(k) ? t(k as never) : null);
  const formError = problems.length ? new Error(problems.map((k) => t(k as never)).join(" ")) : write.error;

  const linkBox = (l: NetworkDocument["links"][number]) => (
    <li key={l.id}>
      <Checkbox checked={links.includes(l.id)} onChange={(on) => toggle(links, setLinks, l.id, on)}>
        {linkName(doc, l)}
      </Checkbox>
    </li>
  );

  return (
    <FormDialog
      open={open}
      title={a ? t("acqEdit") : t("acqAdd")}
      description={t("acqDescription")}
      onClose={onClose}
      onSubmit={submit}
      pending={write.isPending}
      error={formError}
      submitLabel={a ? t("saveChanges") : t("acqAdd")}
      panel
    >
      <Field label={t("acqName")} hint={t("acqNameHint")} error={err("acqNameRequired")}>
        <input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} placeholder={t("acqNamePlaceholder")} />
      </Field>

      <fieldset className="flex flex-col gap-2 rounded-lg border border-line p-4">
        <legend className="px-1 text-sm font-medium text-fg">{t("acqInstruments")}</legend>
        {has("acqInstrumentRequired") && <p role="alert" className="text-xs text-bad">{t("acqInstrumentRequired")}</p>}
        {siteGroups.length === 0 ? (
          <p className="text-xs text-fg-muted">{t("acqNoInstruments")}</p>
        ) : (
          <div className="flex max-h-56 flex-col gap-3 overflow-y-auto">
            {siteGroups.map((g) => (
              <div key={g.id}>
                <p className="mb-1 text-xs font-medium text-fg-muted">{g.label}</p>
                <ul className="flex flex-col gap-1">
                  {g.list.map((i) => (
                    <li key={i.id}>
                      <Checkbox checked={instruments.includes(i.id)} onChange={(on) => toggle(instruments, setInstruments, i.id, on)}>
                        {t("acqInstrumentOption", { kind: i.kind, model: i.model, serial: i.serial || "—" })}
                      </Checkbox>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        )}
      </fieldset>

      <Field label={t("acqHost")} hint={t("acqHostHint")} error={err("acqHostRequired")}>
        <select className={inputClass} value={host} onChange={(e) => setHost(e.target.value)}>
          <option value="">{t("acqChooseHost")}</option>
          {computers.map((c) => (
            <option key={c.id} value={c.id}>
              {t("acqHostOption", { tag: c.asset_tag, model: c.model, os: c.os ? osLabel(c.os) : t("osUnknown"), site: c.site_id ? siteLocation(doc, c.site_id) : t("acqNoSite") })}
            </option>
          ))}
        </select>
      </Field>
      {computers.length === 0 && (
        <p className="-mt-3 text-xs text-fg-muted">
          {t("acqNoComputers")} {registerComputer}
        </p>
      )}

      <div className="grid gap-4 md:grid-cols-2">
        <Field label={t("acqMethod")}>
          <select className={inputClass} value={method} onChange={(e) => changeMethod(e.target.value)}>
            {ACQUISITION_METHODS.map((m) => (
              <option key={m} value={m}>
                {methodLabel(m)}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t("acqStation")} hint={legacy ? t("acqStationLegacyHint") : t("acqStationHint")} error={err("acqStationRequired")}>
          <select className={inputClass} value={station} onChange={(e) => setStation(e.target.value)}>
            <option value="">{t("acqNoStation")}</option>
            {stationCodes.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t("acqProtocol")}>
          <select className={inputClass} value={protocol} onChange={(e) => setProtocol(e.target.value)}>
            {ACQUISITION_PROTOCOLS.map((p) => (
              <option key={p} value={p}>
                {protocolLabel(p)}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t("acqEndpoint")} hint={t("acqEndpointHint")} error={err("acqEndpointCredentials") ?? err("acqEndpointFormat")}>
          <input className={`${inputClass} font-mono`} value={endpoint} onChange={(e) => setEndpoint(e.target.value)} placeholder={t("acqEndpointPlaceholder")} />
        </Field>
      </div>

      <fieldset className="flex flex-col gap-2 rounded-lg border border-line p-4">
        <legend className="px-1 text-sm font-medium text-fg">{t("acqLinks")}</legend>
        <p className="-mt-1 text-xs text-fg-muted">{t("acqLinksHint")}</p>
        {nearLinks.length > 0 ? <ul className="flex flex-col gap-1">{nearLinks.map(linkBox)}</ul> : <p className="text-xs text-fg-muted">{t("acqNoSuggestedLinks")}</p>}
        {otherLinks.length > 0 && (
          <details>
            <summary className="cursor-pointer text-xs font-medium text-link">{t("acqOtherLinks", { count: otherLinks.length })}</summary>
            <ul className="mt-2 flex max-h-40 flex-col gap-1 overflow-y-auto">{otherLinks.map(linkBox)}</ul>
          </details>
        )}
      </fieldset>

      <div className="grid gap-4 md:grid-cols-2">
        <Field label={t("acqOutput")} hint={isPlatformMethod(method) ? t("acqOutputPlatformHint") : undefined} error={err("acqPlatformOutput")}>
          <select className={inputClass} value={output} onChange={(e) => setOutput(e.target.value)}>
            {ACQUISITION_OUTPUTS.map((o) => (
              <option key={o} value={o} disabled={isPlatformMethod(method) && o !== "platform"}>
                {outputLabel(o)}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t("acqState")} error={err("acqManagedLegacy")}>
          <select className={inputClass} value={state} onChange={(e) => setState(e.target.value)}>
            {ACQUISITION_STATES.map((s) => (
              <option key={s} value={s}>
                {acquisitionStateLabel(s)}
              </option>
            ))}
          </select>
        </Field>
      </div>
      {output !== "platform" && (
        <Field label={output === "file" ? t("acqOutputPath") : t("acqOutputDatabase")} hint={t("acqOutputDetailHint")}>
          <input className={`${inputClass} font-mono`} value={outputDetail} onChange={(e) => setOutputDetail(e.target.value)} placeholder={output === "file" ? t("acqOutputPathPlaceholder") : t("acqOutputDatabasePlaceholder")} />
        </Field>
      )}
      <Field label={t("acqSoftware")} hint={t("acqSoftwareHint")}>
        <input className={inputClass} value={software} onChange={(e) => setSoftware(e.target.value)} placeholder={t("acqSoftwarePlaceholder")} />
      </Field>
      <Field label={t("acqNotes")}>
        <textarea className={`${inputClass} h-20 py-2`} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </Field>
    </FormDialog>
  );
}
