import { useState, type FormEvent } from "react";
import { format, useT } from "@kalderaio/i18n";
import { Field, inputClass } from "@kalderaio/ui";
import { createLink, updateLink, useRegistryWrite } from "./api";
import { FormDialog } from "./forms";
import { registryMessages } from "./messages";
import { LINK_KINDS, type Link, type NetworkDocument } from "./schema";
import { isRetired, KIND_LABEL, siteLabel } from "./sites";

/** Places a link can join: anything but rooms and retired places, sorted by kind then name. */
function endOptions(doc: NetworkDocument) {
  return doc.sites
    .filter((s) => s.kind !== "room" && !isRetired(s))
    .map((s) => ({ id: s.id, label: format(registryMessages, "placeOption", { label: siteLabel(s), kind: KIND_LABEL[s.kind] }), kind: s.kind }))
    .sort((a, b) => a.kind.localeCompare(b.kind) || a.label.localeCompare(b.label));
}

const HOST_PORT = /^[^\s:]+:\d{1,5}$/;

/**
 * Add or edit a communications link. "From" is the end farther from the office: routes follow links
 * from → to towards the operations centre. The probe is how the gateways check it.
 */
export function LinkDialog({ open, onClose, doc, link, from }: { open: boolean; onClose: () => void; doc: NetworkDocument; link?: Link; from?: string }) {
  const t = useT(registryMessages);
  const editing = Boolean(link);
  const [kind, setKind] = useState(link?.kind ?? "radio");
  const [fromId, setFromId] = useState(link?.from_site_id ?? from ?? "");
  const [toId, setToId] = useState(link?.to_site_id ?? "");
  const [target, setTarget] = useState(link?.probe?.target ?? "");
  const [snmp, setSnmp] = useState(link?.probe?.snmp ?? "");
  const [localError, setLocalError] = useState<string | null>(null);
  const options = endOptions(doc);
  const probe = target.trim() || snmp.trim() ? { target: target.trim(), snmp: snmp.trim() || undefined } : null;
  const write = useRegistryWrite(() =>
    editing && link ? updateLink(link.id, { kind, from_site_id: fromId, to_site_id: toId, probe }) : createLink({ kind, from_site_id: fromId, to_site_id: toId, probe }),
  );

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setLocalError(null);
    if (!fromId || !toId) return setLocalError(t("linkPickBothEnds"));
    if (fromId === toId) return setLocalError(t("linkSameEnds"));
    if (target.trim() && !HOST_PORT.test(target.trim())) return setLocalError(t("linkHostPort"));
    if (snmp.trim() && !HOST_PORT.test(snmp.trim())) return setLocalError(t("linkHostPort"));
    write.mutate(undefined, { onSuccess: onClose });
  };

  const select = (value: string, onChange: (v: string) => void) => (
    <select className={inputClass} value={value} onChange={(e) => onChange(e.target.value)} required>
      <option value="">{t("linkChoose")}</option>
      {options.map((o) => (
        <option key={o.id} value={o.id}>
          {o.label}
        </option>
      ))}
    </select>
  );

  return (
    <FormDialog
      open={open}
      title={editing ? t("linkEdit") : t("linkAdd")}
      description={t("linkDescription")}
      onClose={onClose}
      onSubmit={submit}
      pending={write.isPending}
      error={localError ? new Error(localError) : write.error ? write.error : null}
      submitLabel={editing ? t("saveChanges") : t("linkAdd")}
      panel
    >
      <Field label={t("linkKind")}>
        <select className={inputClass} value={kind} onChange={(e) => setKind(e.target.value)}>
          {LINK_KINDS.map((k) => (
            <option key={k} value={k}>
              {format(registryMessages, `linkKind.${k}` as never)}
            </option>
          ))}
        </select>
      </Field>
      <Field label={t("linkFrom")} hint={t("linkFromHint")}>
        {select(fromId, setFromId)}
      </Field>
      <Field label={t("linkTo")} hint={t("linkToHint")}>
        {select(toId, setToId)}
      </Field>
      <fieldset className="flex flex-col gap-4 rounded-lg border border-line p-4">
        <legend className="px-1 text-sm font-medium text-fg">{t("linkProbe")}</legend>
        <p className="-mt-1 text-xs text-fg-muted">{t("linkProbeHint")}</p>
        <Field label={t("linkProbeTarget")} hint={t("linkProbeTargetHint")}>
          <input className={`${inputClass} font-mono`} value={target} onChange={(e) => setTarget(e.target.value)} placeholder="10.20.1.2:80" />
        </Field>
        <Field label={t("linkProbeSnmp")} hint={t("linkProbeSnmpHint")}>
          <input className={`${inputClass} font-mono`} value={snmp} onChange={(e) => setSnmp(e.target.value)} placeholder="10.20.1.2:161" />
        </Field>
      </fieldset>
    </FormDialog>
  );
}
