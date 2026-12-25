import { useState, type FormEvent } from "react";
import { format, useT } from "@kalderaio/i18n";
import { registryMessages } from "../messages";
import { Field, inputClass } from "@kalderaio/ui";
import { osLabel } from "../acquisition";
import { ASSET_OS, type NetworkDocument } from "../schema";
import { KIND_LABEL, lifecycleLabel, siteLabel, siteLocation } from "../sites";
import { createAsset, transitionAsset, updateAsset, useRegistryWrite } from "../api";
import { FormDialog } from "./FormDialog";

/** Sites an asset can be placed at: every place, rooms named with their building. */
function placeOptions(doc: NetworkDocument) {
  return doc.sites
    .map((s) => ({ id: s.id, label: s.kind === "room" ? siteLocation(doc, s.id) : format(registryMessages, "placeOption", { label: siteLabel(s), kind: KIND_LABEL[s.kind] }) }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

export function AssetDialog({ open, onClose, doc }: { open: boolean; onClose: () => void; doc: NetworkDocument }) {
  const t = useT(registryMessages);
  const [kind, setKind] = useState("seismometer");
  const [os, setOs] = useState("");
  const [model, setModel] = useState("");
  const [serial, setSerial] = useState("");
  const [place, setPlace] = useState<"store" | "site">("store");
  const [store, setStore] = useState("Store B");
  const options = placeOptions(doc);
  const [siteId, setSiteId] = useState(options[0]?.id ?? "");
  const [localError, setLocalError] = useState<string | null>(null);
  const write = useRegistryWrite(() =>
    createAsset({ kind, model, serial, ...(kind === "edge-computer" && os ? { os } : {}), ...(place === "store" ? { store } : { site_id: siteId, x: 1, y: 1 }) }),
  );
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    if (!model.trim()) return setLocalError(t("enterTheModel"));
    write.mutate(undefined, { onSuccess: onClose });
  };
  return (
    <FormDialog
      open={open}
      title={t("registerAnAsset")}
      description={t("assetsStartInStock")}
      onClose={onClose}
      onSubmit={submit}
      pending={write.isPending}
      error={localError ? new Error(localError) : write.error ? write.error : null}
      submitLabel={t("registerAsset")}
    >
      <div className="grid gap-4 md:grid-cols-2">
        <Field label={t("kind")}>
          <select className={inputClass} value={kind} onChange={(e) => setKind(e.target.value)}>
            {["seismometer", "digitizer", "tiltmeter", "gnss", "gas", "weather", "radio", "battery", "solar", "camera", "server", "edge-computer", "monitor", "other"].map((k) => <option key={k} value={k}>{k}</option>)}
          </select>
        </Field>
        {kind === "edge-computer" && (
          <Field label={t("assetOs")} hint={t("assetOsHint")}>
            <select className={inputClass} value={os} onChange={(e) => setOs(e.target.value)}>
              <option value="">{t("assetOsNone")}</option>
              {ASSET_OS.map((o) => <option key={o} value={o}>{osLabel(o)}</option>)}
            </select>
          </Field>
        )}
        <Field label={t("model")}>
          <input className={inputClass} value={model} onChange={(e) => setModel(e.target.value)} required />
        </Field>
        <Field label={t("serial")}>
          <input className={inputClass} value={serial} onChange={(e) => setSerial(e.target.value)} />
        </Field>
        <Field label={t("placement")}>
          <select className={inputClass} value={place} onChange={(e) => setPlace(e.target.value as typeof place)}>
            <option value="store">{t("inStockStore")}</option>
            <option value="site">{t("installedAtASite")}</option>
          </select>
        </Field>
        {place === "store" && (
          <Field label={t("store")}><input className={inputClass} value={store} onChange={(e) => setStore(e.target.value)} /></Field>
        )}
        {place === "site" && (
          <Field label={t("site")}>
            <select className={inputClass} value={siteId} onChange={(e) => setSiteId(e.target.value)}>
              {options.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
            </select>
          </Field>
        )}
      </div>
    </FormDialog>
  );
}

/** Sets the operating system of a computer (edge-computer); "Not recorded" clears it. */
export function AssetOsDialog({ open, onClose, asset }: { open: boolean; onClose: () => void; asset: NetworkDocument["assets"][number] }) {
  const t = useT(registryMessages);
  const [os, setOs] = useState(asset.os);
  const write = useRegistryWrite(() => updateAsset(asset.id, { os }));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    write.mutate(undefined, { onSuccess: onClose });
  };
  return (
    <FormDialog open={open} title={t("assetOsTitle", { tag: asset.asset_tag })} onClose={onClose} onSubmit={submit} pending={write.isPending} error={write.error} submitLabel={t("saveChanges")}>
      <Field label={t("assetOs")} hint={t("assetOsHint")}>
        <select className={inputClass} value={os} onChange={(e) => setOs(e.target.value)}>
          <option value="">{t("assetOsNone")}</option>
          {ASSET_OS.map((o) => <option key={o} value={o}>{osLabel(o)}</option>)}
        </select>
      </Field>
    </FormDialog>
  );
}

// ---------- Lifecycle transition ----------

export const ALLOWED_NEXT: Record<string, string[]> = {
  in_stock: ["installed", "decommissioned"],
  installed: ["in_repair", "in_stock", "decommissioned"],
  in_repair: ["installed", "decommissioned"],
  decommissioned: [],
};

export function TransitionDialog({
  open,
  onClose,
  assetId,
  assetTag,
  from,
  doc,
}: {
  open: boolean;
  onClose: () => void;
  assetId: string;
  assetTag: string;
  from: string;
  doc: NetworkDocument;
}) {
  const t = useT(registryMessages);
  const options = ALLOWED_NEXT[from] ?? [];
  const [to, setTo] = useState(options[0] ?? "");
  const places = placeOptions(doc);
  const [siteId, setSiteId] = useState(places[0]?.id ?? "");
  const [store, setStore] = useState("Store B");
  const [note, setNote] = useState("");
  const [localError, setLocalError] = useState<string | null>(null);
  const write = useRegistryWrite(() =>
    transitionAsset(assetId, {
      to,
      note,
      ...(to === "installed" ? { site_id: siteId, x: 0, y: 0 } : {}),
      ...(to === "in_stock" ? { store } : {}),
    }),
  );
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    if (!to) return setLocalError(t("thisAssetCannotChange"));
    if (to === "installed" && !siteId) return setLocalError(t("chooseTheSiteWhere"));
    if (to === "in_repair" && !note.trim()) return setLocalError(t("sayWhatFailedFor"));
    write.mutate(undefined, { onSuccess: onClose });
  };
  return (
    <FormDialog
      open={open}
      title={t("changeStateOf", { assetTag })}
      description={t("currentlyOnlyTheMoves", { state: lifecycleLabel(from).toLowerCase() })}
      onClose={onClose}
      onSubmit={submit}
      pending={write.isPending}
      error={localError ? new Error(localError) : write.error ? write.error : null}
      submitLabel={t("recordChange")}
    >
      {options.length === 0 ? (
        <p className="type-body text-fg-muted">{t("thisAssetIsDecommissioned")}</p>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          <Field label={t("newState")}>
            <select className={inputClass} value={to} onChange={(e) => setTo(e.target.value)}>
              {options.map((o) => <option key={o} value={o}>{lifecycleLabel(o)}</option>)}
            </select>
          </Field>
          {to === "installed" && (
            <Field label={t("site")}>
              <select className={inputClass} value={siteId} onChange={(e) => setSiteId(e.target.value)}>
                {places.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
              </select>
            </Field>
          )}
          {to === "in_stock" && (
            <Field label={t("store")}><input className={inputClass} value={store} onChange={(e) => setStore(e.target.value)} /></Field>
          )}
          <div className="md:col-span-2">
            <Field label={t("note")} hint={t("requiredWhenTheAsset")}>
              <textarea className={inputClass + " h-20 py-2"} value={note} onChange={(e) => setNote(e.target.value)} />
            </Field>
          </div>
        </div>
      )}
    </FormDialog>
  );
}
