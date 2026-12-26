import { useId, useMemo, useRef, useState, type FormEvent } from "react";
import { clsx } from "clsx";
import { dayEnd, formatDateTime, inputZone, useDisplayZone, useLocale } from "@openkaldera/i18n";
import { useChangeBindings, useIamGroups, useIamUsers, usePlatformPermissions, type Grant } from "@openkaldera/sdk";
import { Button, Dialog, Field, Input, Select } from "@openkaldera/ui";
import { useAccessLabels } from "./labels";
import { directBindings, draftPrincipal, shareableRoles, validateShare, type ShareDraft, type ShareErrors } from "./model";
import { PrincipalMark } from "./PrincipalMark";

const ERROR_KEYS = {
  required: "errRequired",
  email: "errEmail",
  groupId: "errGroupId",
  groupNotAllowed: "errGroupNotAllowed",
  role: "errRole",
  past: "errPast",
} as const;

/** Gives and withdraws roles on one resource. IAM refuses anyone who does not own it. */
export function ShareDialog({ open, onClose, resource, label, grants }: { open: boolean; onClose: () => void; resource: string; label: string; grants: readonly Grant[] }) {
  const l = useAccessLabels();
  const locale = useLocale();
  const zone = useDisplayZone();
  const roles = shareableRoles(resource);
  const platform = usePlatformPermissions(["iam.users.list", "iam.groups.list"]);
  const users = useIamUsers(open && platform.can("iam.users.list"));
  const groups = useIamGroups(open && platform.can("iam.groups.list"));
  const change = useChangeBindings();
  const [draft, setDraft] = useState<ShareDraft>({ kind: "user", principal: "", role: roles.includes("viewer") ? "viewer" : (roles[0] ?? ""), until: "" });
  const who = useRef<HTMLInputElement>(null);
  const [errors, setErrors] = useState<ShareErrors>({});
  const [status, setStatus] = useState<string>("");
  const listId = useId();
  const current = useMemo(() => directBindings(grants, resource), [grants, resource]);
  const groupNames = useMemo(() => new Map((groups.data ?? []).map((g) => [g.id, g.display_name || g.id])), [groups.data]);
  const suggestions = draft.kind === "user" ? (users.data ?? []).map((u) => ({ value: u.email, label: u.display_name })) : (groups.data ?? []).map((g) => ({ value: g.id, label: g.display_name }));
  const err = (k: keyof ShareErrors) => (errors[k] ? l.t(ERROR_KEYS[errors[k]!]) : null);
  const failed = (e: Error) => setStatus(l.t("shareFailed", { reason: e.message }));

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const found = validateShare(draft, resource);
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    const principal = draftPrincipal(draft);
    change.mutate(
      { grant: [{ resource, role: draft.role, principal, valid_until: dayEnd(draft.until) }] },
      {
        onSuccess: () => {
          setStatus(l.t("shareGranted", { principal: l.principal(principal, groupNames), role: l.role(draft.role) }));
          setDraft((d) => ({ ...d, principal: "", until: "" }));
        },
        onError: failed,
      },
    );
  };
  const remove = (b: { principal: string; role: string }) =>
    change.mutate(
      { withdraw: [{ resource, role: b.role, principal: b.principal }] },
      { onSuccess: () => setStatus(l.t("shareRemoved", { role: l.role(b.role), principal: l.principal(b.principal, groupNames) })), onError: failed },
    );

  return (
    <Dialog
      open={open}
      onClose={onClose}
      initialFocus={who}
      title={l.t("shareTitle", { resource: label })}
      description={l.t("shareDescription")}
      footer={
        <Button onClick={onClose}>
          {l.t("shareDone")}
        </Button>
      }
    >
      <div className="flex flex-col gap-6">
        <section aria-labelledby={`${listId}-current`}>
          <h3 id={`${listId}-current`} className="mb-2 text-sm font-semibold text-fg">
            {l.t("shareCurrent")}
          </h3>
          {current.length === 0 ? (
            <p className="text-sm text-fg-muted">{l.t("shareCurrentNone")}</p>
          ) : (
            <ul className="divide-y divide-line">
              {current.map((b) => (
                <li key={`${b.principal} ${b.role}`} className="flex flex-wrap items-center gap-2 py-1.5">
                  <PrincipalMark principal={b.principal} />
                  <span className="min-w-0 flex-1 truncate text-sm text-fg">{l.principal(b.principal, groupNames)}</span>
                  <span className="text-xs font-medium text-fg-muted">{l.role(b.role)}</span>
                  {b.validUntil && <span className="text-xs text-warn">{l.t("until", { date: formatDateTime(b.validUntil, { dateStyle: "medium" }, locale) })}</span>}
                  <Button size="sm" variant="danger" disabled={change.isPending} onClick={() => remove(b)} aria-label={l.t("shareRemoveLabel", { role: l.role(b.role), principal: l.principal(b.principal, groupNames) })}>
                    {l.t("shareRemove")}
                  </Button>
                </li>
              ))}
            </ul>
          )}
          <p className="mt-2 text-xs text-fg-muted">{l.t("shareInheritedNote")}</p>
        </section>

        <form onSubmit={submit} noValidate aria-labelledby={`${listId}-add`} className="flex flex-col gap-4 border-t border-line pt-4">
          <h3 id={`${listId}-add`} className="text-sm font-semibold text-fg">
            {l.t("shareAdd")}
          </h3>
          <fieldset className="flex flex-col gap-1.5">
            <legend className="mb-1.5 text-xs font-medium text-fg">{l.t("shareKind")}</legend>
            <div className="inline-flex w-fit rounded-lg border border-line p-0.5">
              {(["user", "group"] as const).map((k) => (
                <label key={k} className={clsx("cursor-pointer rounded-md px-3 py-1 text-sm", draft.kind === k ? "bg-accent-soft text-accent" : "text-fg-muted")}>
                  <input type="radio" name={`${listId}-kind`} className="sr-only" checked={draft.kind === k} onChange={() => setDraft((d) => ({ ...d, kind: k, principal: "" }))} />
                  {k === "user" ? l.t("sharePerson") : l.t("shareGroup")}
                </label>
              ))}
            </div>
          </fieldset>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={draft.kind === "user" ? l.t("sharePersonField") : l.t("shareGroupField")} hint={draft.kind === "user" ? l.t("sharePersonHint") : l.t("shareGroupHint")} error={err("principal")}>
              <Input
                ref={who}
                type={draft.kind === "user" ? "email" : "text"}
                list={suggestions.length ? `${listId}-who` : undefined}
                autoComplete="off"
                value={draft.principal}
                invalid={!!errors.principal}
                onChange={(e) => setDraft((d) => ({ ...d, principal: e.target.value }))}
              />
            </Field>
            <Field label={l.t("shareRole")} hint={l.roleHint(draft.role) || undefined} error={err("role")}>
              <Select value={draft.role} invalid={!!errors.role} onChange={(e) => setDraft((d) => ({ ...d, role: e.target.value }))} options={roles.map((r) => ({ value: r, label: l.role(r) }))} />
            </Field>
            <Field label={inputZone(zone).label(l.t("shareUntil"))} hint={l.t("shareUntilHint")} error={err("until")}>
              <Input type="date" value={draft.until} invalid={!!errors.until} onChange={(e) => setDraft((d) => ({ ...d, until: e.target.value }))} />
            </Field>
          </div>
          {suggestions.length > 0 && (
            <datalist id={`${listId}-who`}>
              {suggestions.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </datalist>
          )}
          <div className="flex flex-wrap items-center justify-end gap-3">
            <span role="status" className={clsx("text-sm", change.isError ? "text-bad" : "text-fg-muted")}>
              {status}
            </span>
            <Button type="submit" variant="primary" loading={change.isPending}>
              {l.t("shareSubmit")}
            </Button>
          </div>
        </form>
      </div>
    </Dialog>
  );
}
