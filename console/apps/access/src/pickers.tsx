import { useId, useState } from "react";
import { useT } from "@openkaldera/app-sdk";
import { useIamGroups, useIamUsers, usePlatformPermissions } from "@openkaldera/sdk";
import { Field, Input, Select } from "@openkaldera/ui";
import { accessMessages } from "./messages";
import { buildResource, pickResource, PICKABLE_TYPES, resourceFields, type PickedResource, type ResourceResult } from "./model";

type Key = keyof (typeof accessMessages)["en"];

export function useTypeLabel() {
  const t = useT(accessMessages);
  return (type: string) => (`rtype_${type}` in accessMessages.en ? t(`rtype_${type}` as Key) : type);
}

/** Picks a resource by its type and ids, or from a pasted full name, and shows the full name they make. */
export function ResourcePicker({ value, onChange, error }: { value: PickedResource; onChange: (v: PickedResource) => void; error?: string | null }) {
  const t = useT(accessMessages);
  const typeLabel = useTypeLabel();
  const [pasted, setPasted] = useState("");
  const fields = resourceFields(value.type);
  const result: ResourceResult = buildResource(value);
  const paste = (text: string) => {
    setPasted(text);
    const p = pickResource(text);
    if (p) onChange(p);
  };
  return (
    <fieldset className="flex min-w-0 flex-col gap-3">
      <legend className="mb-1 text-xs font-medium text-fg">{t("resource")}</legend>
      <div className="grid gap-3 sm:grid-cols-[minmax(0,12rem)_1fr]">
        <Field label={t("resourceType")}>
          <Select value={value.type} onChange={(e) => onChange({ type: e.target.value, ids: {} })} options={PICKABLE_TYPES.map((x) => ({ value: x, label: typeLabel(x) }))} />
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          {fields.map((f) => (
            <Field key={f} label={typeLabel(f)}>
              <Input value={value.ids[f] ?? ""} onChange={(e) => onChange({ ...value, ids: { ...value.ids, [f]: e.target.value } })} autoComplete="off" />
            </Field>
          ))}
        </div>
      </div>
      <Field label={t("resourcePaste")} hint={t("resourcePasteHint")}>
        <Input value={pasted} onChange={(e) => paste(e.target.value)} placeholder={t("resourcePastePlaceholder")} autoComplete="off" invalid={!!pasted && !pickResource(pasted)} />
      </Field>
      <p className="text-xs text-fg-muted" aria-live="polite">
        {"name" in result ? (
          <>
            {t("resourceName")} <code className="break-all font-mono text-fg">{result.name}</code>
          </>
        ) : (
          (error ?? (result.error === "missing" ? t("resourceMissing", { field: typeLabel(result.field ?? "") }) : t("resourceInvalid")))
        )}
      </p>
    </fieldset>
  );
}

/** A principal typed or picked from people and groups (listed for those who may list them). */
export function PrincipalField({ label, hint, value, onChange, error, placeholder }: { label: string; hint?: string; value: string; onChange: (v: string) => void; error?: string | null; placeholder?: string }) {
  const id = useId();
  const perms = usePlatformPermissions(["iam.users.list", "iam.groups.list"]);
  const users = useIamUsers(perms.can("iam.users.list"));
  const groups = useIamGroups(perms.can("iam.groups.list"));
  const options = [...(users.data ?? []).map((u) => ({ value: `user:${u.email}`, label: u.display_name })), ...(groups.data ?? []).map((g) => ({ value: `group:${g.id}`, label: g.display_name }))];
  return (
    <>
      <Field label={label} hint={hint} error={error}>
        <Input value={value} onChange={(e) => onChange(e.target.value)} list={options.length ? `${id}-list` : undefined} autoComplete="off" placeholder={placeholder} invalid={!!error} />
      </Field>
      {options.length > 0 && (
        <datalist id={`${id}-list`}>
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </datalist>
      )}
    </>
  );
}
