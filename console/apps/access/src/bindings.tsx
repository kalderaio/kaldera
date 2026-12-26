import { useMemo, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { Clock, Layers, UsersRound } from "lucide-react";
import { dayEnd, formatDateTime, useInputZone, useT } from "@openkaldera/app-sdk";
import { shareableRoles, useAccessLabels } from "@openkaldera/registry";
import { ApiError, useApplyPreset, useChangeBindings, usePermissions, usePlatformPermissions, usePresets, usePrincipalBindings, type Preset } from "@openkaldera/sdk";
import { Button, Card, Container, Dialog, EmptyState, ErrorState, Field, Input, Loading, Select, Textarea } from "@openkaldera/ui";
import { accessMessages } from "./messages";
import { bindingsByResource, buildResource, presetParams, type PickedResource } from "./model";
import { ResourcePicker } from "./pickers";
import { RoleChip } from "./shared";

/**
 * A principal's bindings as cards, one per resource with its roles as chips. Roles held through a group say so; the
 * ones given to the principal itself can be withdrawn by an owner of the resource.
 */
export function PrincipalBindings({ principal, title, description, grant = true }: { principal: string; title?: string; description?: string; grant?: boolean }) {
  const t = useT(accessMessages);
  const l = useAccessLabels();
  const bindings = usePrincipalBindings(principal);
  const groups = useMemo(() => bindingsByResource(bindings.data ?? []), [bindings.data]);
  const perms = usePermissions(
    groups.map((g) => g.resource),
    ["iam.bindings.set"],
  );
  const change = useChangeBindings();
  const [granting, setGranting] = useState(false);
  const [presetting, setPresetting] = useState(false);
  const platform = usePlatformPermissions(["iam.bindings.set"]);
  let body;
  if (bindings.isPending) body = <Loading label={t("loadingBindings")} />;
  else if (bindings.isError) body = <ErrorState error={bindings.error} onRetry={() => bindings.refetch()} />;
  else if (groups.length === 0) body = <EmptyState icon={Layers} title={t("noBindings")} description={t("noBindingsBody")} />;
  else
    body = (
      <ul className="grid gap-3 sm:grid-cols-2">
        {groups.map((g) => (
          <li key={g.resource}>
            <Card className="flex h-full flex-col gap-2 p-3">
              <div className="min-w-0">
                <h3 className="truncate text-sm font-semibold text-fg">{l.resource(g.resource)}</h3>
                <code className="block truncate font-mono text-xs text-fg-muted" title={g.resource}>
                  {g.resource}
                </code>
              </div>
              <ul className="flex flex-col gap-1.5">
                {g.grants.map((b) => {
                  const viaGroup = b.principal !== principal && b.principal.startsWith("group:");
                  return (
                    <li key={`${b.principal} ${b.role}`} className="flex flex-wrap items-center gap-2 text-xs">
                      <RoleChip>{l.role(b.role)}</RoleChip>
                      {viaGroup && (
                        <Link to={`/access/groups/${encodeURIComponent(b.principal.slice(6))}`} className="inline-flex items-center gap-1 text-link hover:underline">
                          <UsersRound aria-hidden className="size-3" />
                          {t("viaGroup", { group: b.principal.slice(6) })}
                        </Link>
                      )}
                      {b.valid_until && (
                        <span className="inline-flex items-center gap-1 text-warn" title={formatDateTime(b.valid_until)}>
                          <Clock aria-hidden className="size-3" />
                          {t("untilDate", { date: formatDateTime(b.valid_until, { dateStyle: "medium" }) })}
                        </span>
                      )}
                      {!viaGroup && (
                        <Button
                          size="sm"
                          variant="danger"
                          className="ms-auto"
                          disabledReason={perms.reason("iam.bindings.set", g.resource)}
                          disabled={change.isPending}
                          aria-label={t("withdrawLabel", { role: l.role(b.role), resource: l.resource(g.resource) })}
                          onClick={() => change.mutate({ withdraw: [{ resource: g.resource, role: b.role, principal }] })}
                        >
                          {t("withdraw")}
                        </Button>
                      )}
                    </li>
                  );
                })}
              </ul>
            </Card>
          </li>
        ))}
      </ul>
    );
  return (
    <Container
      title={title ?? t("bindingsOf", { principal })}
      description={description ?? t("bindingsOfDescription")}
      actions={
        grant ? (
          <>
            <Button size="sm" onClick={() => setPresetting(true)} disabledReason={platform.reason("iam.bindings.set")}>
              {t("applyPreset")}
            </Button>
            <Button size="sm" variant="primary" onClick={() => setGranting(true)}>
              {t("grantRole")}
            </Button>
          </>
        ) : undefined
      }
    >
      {body}
      {change.isError && (
        <p role="alert" className="mt-3 text-sm text-bad">
          {t("saveFailed", { reason: change.error.message })}
        </p>
      )}
      {granting && <GrantDialog principal={principal} onClose={() => setGranting(false)} />}
      {presetting && <ApplyPresetDialog principal={principal} onClose={() => setPresetting(false)} />}
    </Container>
  );
}

/** Gives a principal a role on any resource: the resource picker, its roles and an optional end. */
function GrantDialog({ principal, onClose }: { principal: string; onClose: () => void }) {
  const t = useT(accessMessages);
  const l = useAccessLabels();
  const [picked, setPicked] = useState<PickedResource>({ type: "platform", ids: {} });
  const result = buildResource(picked);
  const name = "name" in result ? result.name : undefined;
  const roles = name ? shareableRoles(name) : [];
  const [role, setRole] = useState("viewer");
  const zone = useInputZone();
  const [until, setUntil] = useState("");
  const perms = usePermissions(name, ["iam.bindings.set"]);
  const change = useChangeBindings();
  const chosen = roles.includes(role) ? role : (roles[0] ?? "");
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!name || !chosen) return;
    change.mutate({ grant: [{ resource: name, role: chosen, principal, valid_until: dayEnd(until, zone.zone) }] }, { onSuccess: onClose });
  };
  return (
    <Dialog open onClose={onClose} title={t("grantTitle", { principal })} description={t("grantDescription")}>
      <form onSubmit={submit} className="flex flex-col gap-4">
        <ResourcePicker value={picked} onChange={setPicked} />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t("role")} hint={l.roleHint(chosen) || undefined}>
            <Select value={chosen} onChange={(e) => setRole(e.target.value)} options={roles.map((r) => ({ value: r, label: l.role(r) }))} disabled={roles.length === 0} />
          </Field>
          <Field label={zone.label(t("until"))} hint={t("untilHint")}>
            <Input type="date" value={until} onChange={(e) => setUntil(e.target.value)} />
          </Field>
        </div>
        {change.isError && (
          <p role="alert" className="text-sm text-bad">
            {t("saveFailed", { reason: change.error.message })}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            {t("cancel")}
          </Button>
          <Button type="submit" variant="primary" loading={change.isPending} disabledReason={!name ? t("resourceInvalid") : perms.reason("iam.bindings.set")}>
            {t("grantRole")}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** Grants a preset's bindings to a principal in one request, with the lists it takes and an optional end. */
export function ApplyPresetDialog({ principal, preset: initial, onClose }: { principal?: string; preset?: string; onClose: () => void }) {
  const t = useT(accessMessages);
  const presets = usePresets();
  const apply = useApplyPreset();
  const [who, setWho] = useState(principal ?? "");
  const [id, setId] = useState(initial ?? "");
  const [params, setParams] = useState<Record<string, string>>({});
  const zone = useInputZone();
  const [until, setUntil] = useState("");
  const [error, setError] = useState<string | null>(null);
  const preset = presets.data?.find((p) => p.id === id);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!preset) return setError(t("presetRequired"));
    if (!who.trim()) return setError(t("principalRequired"));
    const { resources, wrong } = presetParams(preset, params);
    if (wrong.length) return setError(t("presetWrongNames", { names: wrong.join(", ") }));
    apply.mutate(
      { preset: preset.id, principal: who.trim(), resources: Object.keys(resources).length ? resources : undefined, valid_until: dayEnd(until, zone.zone) },
      { onSuccess: onClose, onError: (err) => setError(err instanceof ApiError ? err.message : t("applyFailed")) },
    );
  };
  return (
    <Dialog open onClose={onClose} title={t("applyPresetTitle")} description={t("applyPresetDescription")}>
      <form onSubmit={submit} className="flex flex-col gap-4">
        {principal === undefined && (
          <Field label={t("principal")} hint={t("principalHint")}>
            <Input value={who} onChange={(e) => setWho(e.target.value)} autoComplete="off" />
          </Field>
        )}
        <Field label={t("preset")}>
          <Select value={id} onChange={(e) => setId(e.target.value)} placeholder={t("presetChoose")} options={(presets.data ?? []).map((p) => ({ value: p.id, label: p.display_name || p.id }))} />
        </Field>
        {preset && <PresetBindings preset={preset} />}
        {preset?.bindings
          .filter((b) => b.param)
          .map((b) => (
            <Field key={b.param} label={t("presetParam", { param: b.param })} hint={t("presetParamHint", { type: b.type })}>
              <Textarea value={params[b.param] ?? ""} onChange={(e) => setParams({ ...params, [b.param]: e.target.value })} />
            </Field>
          ))}
        <Field label={zone.label(t("until"))} hint={t("untilHint")}>
          <Input type="date" value={until} onChange={(e) => setUntil(e.target.value)} />
        </Field>
        {error && (
          <p role="alert" className="text-sm text-bad">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            {t("cancel")}
          </Button>
          <Button type="submit" variant="primary" loading={apply.isPending}>
            {t("applyPreset")}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

/** What a preset grants: each role on its resource, or on the resources listed when it is applied. */
export function PresetBindings({ preset }: { preset: Preset }) {
  const t = useT(accessMessages);
  const l = useAccessLabels();
  return (
    <ul className="flex flex-col gap-1 text-xs">
      {preset.bindings.map((b, i) => (
        <li key={i} className="flex flex-wrap items-center gap-2">
          <RoleChip>{l.role(b.role)}</RoleChip>
          <span className="text-fg-muted">{b.param ? t("presetOnListed", { param: b.param }) : t("presetOn", { resource: l.resource(b.resource) })}</span>
        </li>
      ))}
    </ul>
  );
}
