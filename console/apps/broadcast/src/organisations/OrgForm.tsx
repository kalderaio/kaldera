import { useEffect, useState } from "react";
import { useNotify } from "@openkaldera/app-sdk";
import { Button, Dialog, ErrorState, Field, Input, Select, Textarea } from "@openkaldera/ui";
import { useSaveOrganisation } from "../api/hooks";
import { ORG_TYPES, type Organisation, type OrganisationInput } from "../api/schemas";
import { formatPhone, isEmail, normalisePhone } from "../model/address";
import { useBT } from "../text";

const blank = (o: Organisation | null): OrganisationInput => ({
  display_name: o?.display_name ?? "",
  type: o?.type ?? "other",
  region: o?.region ?? "",
  phone: o?.phone ? formatPhone(o.phone) : "",
  email: o?.email ?? "",
  website: o?.website ?? "",
  notes: o?.notes ?? "",
});

export function OrgForm({ open, org, onClose, onSaved }: { open: boolean; org: Organisation | null; onClose: () => void; onSaved?: (o: Organisation) => void }) {
  const t = useBT();
  const notify = useNotify();
  const save = useSaveOrganisation();
  const [d, setD] = useState(() => blank(org));
  const [tried, setTried] = useState(false);
  useEffect(() => {
    if (open) {
      setD(blank(org));
      setTried(false);
      save.reset();
    }
  }, [open, org?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const errors = {
    name: tried && !d.display_name.trim() ? t("errName") : null,
    phone: tried && d.phone.trim() && !normalisePhone(d.phone) ? t("errPhone") : null,
    email: tried && d.email.trim() && !isEmail(d.email) ? t("errEmail") : null,
  };
  const set = <K extends keyof OrganisationInput>(k: K, v: OrganisationInput[K]) => setD((x) => ({ ...x, [k]: v }));
  const submit = () => {
    setTried(true);
    if (!d.display_name.trim() || (d.phone.trim() && !normalisePhone(d.phone)) || (d.email.trim() && !isEmail(d.email))) return;
    save.mutate(
      { id: org?.id, input: d },
      {
        onSuccess: (o) => {
          notify({ type: "success", header: t("orgSaved", { name: o.display_name }) });
          onSaved?.(o);
          onClose();
        },
      },
    );
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={org ? t("editOrg") : t("newOrg")}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t("cancel")}
          </Button>
          <Button variant="primary" loading={save.isPending} onClick={submit}>
            {org ? t("saveChanges") : t("create")}
          </Button>
        </>
      }
    >
      <form
        className="grid gap-4 sm:grid-cols-2"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <div className="sm:col-span-2">
          <Field label={t("fOrgName")} error={errors.name}>
            <Input value={d.display_name} onChange={(e) => set("display_name", e.target.value)} />
          </Field>
        </div>
        <Field label={t("fOrgType")}>
          <Select value={d.type} onChange={(e) => set("type", e.target.value as OrganisationInput["type"])} options={ORG_TYPES.map((x) => ({ value: x, label: t(`org_${x}`) }))} />
        </Field>
        <Field label={t("fRegion")}>
          <Input value={d.region} onChange={(e) => set("region", e.target.value)} />
        </Field>
        <Field label={t("fOrgPhone")} error={errors.phone}>
          <Input type="tel" value={d.phone} onChange={(e) => set("phone", e.target.value)} />
        </Field>
        <Field label={t("fOrgEmail")} error={errors.email}>
          <Input type="email" value={d.email} onChange={(e) => set("email", e.target.value)} />
        </Field>
        <div className="sm:col-span-2">
          <Field label={t("fWebsite")}>
            <Input type="url" value={d.website} onChange={(e) => set("website", e.target.value)} />
          </Field>
        </div>
        <div className="sm:col-span-2">
          <Field label={t("fNotes")}>
            <Textarea rows={3} value={d.notes} onChange={(e) => set("notes", e.target.value)} />
          </Field>
        </div>
        {save.error && (
          <div className="sm:col-span-2">
            <ErrorState error={save.error} />
          </div>
        )}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}
