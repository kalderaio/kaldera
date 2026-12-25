import { useId, useMemo, useState, type ReactNode } from "react";
import { clsx } from "clsx";
import { Building2, Check, ChevronDown, Clock, LayoutGrid, List, Search, Share2, UsersRound, type LucideIcon } from "lucide-react";
import { formatDateTime, useLocale } from "@openkaldera/i18n";
import { useChangeBindings, useIamGroups, usePermissions, usePlatformPermissions, useResourceAccess } from "@openkaldera/sdk";
import { Button, Container, ErrorState, IconButton, Input, Loading, Select } from "@openkaldera/ui";
import { useAccessLabels } from "./labels";
import {
  accessByPrincipal,
  accessSummary,
  filterAccess,
  shareableRoles,
  type AccessFilter,
  type AccessGrant,
  type AccessSource,
  type KindFilter,
  type PrincipalAccess,
} from "./model";
import { PrincipalMark } from "./PrincipalMark";
import { ShareDialog } from "./ShareDialog";

const SHOWN = 12;

type Labels = ReturnType<typeof useAccessLabels>;
type Names = ReadonlyMap<string, string>;

const SOURCE_ICON: Record<AccessSource["kind"], LucideIcon> = { direct: Check, group: UsersRound, inherited: Building2 };

function sourceText(l: Labels, s: AccessSource, groupNames: Names) {
  if (s.kind === "direct") return l.t("sourceDirect");
  if (s.kind === "inherited") return l.t("sourceInherited", { resource: l.resource(s.resource) });
  const group = l.principal(s.group, groupNames);
  return s.inherited ? l.t("sourceGroupInherited", { group, resource: l.resource(s.resource) }) : l.t("sourceGroup", { group });
}

function Until({ at }: { at: string }) {
  const l = useAccessLabels();
  const locale = useLocale();
  return (
    <span className="inline-flex items-center gap-0.5 whitespace-nowrap text-warn">
      <Clock aria-hidden className="size-3" />
      {l.t("until", { date: formatDateTime(at, { dateStyle: "medium" }, locale) })}
    </span>
  );
}

/**
 * One way a principal holds roles here, as a chip: given here, via a group, or from a containing resource, led by
 * the role granted there when it is not one of this resource's (Administrator on the platform).
 */
function SourceChip({ s, groupNames }: { s: AccessGrant; groupNames: Names }) {
  const l = useAccessLabels();
  const Icon = s.kind === "direct" ? null : SOURCE_ICON[s.kind];
  return (
    <span className="inline-flex max-w-full items-center gap-1 rounded-md border border-line bg-surface-2 px-1.5 py-0.5 text-xs text-fg-muted">
      {Icon && <Icon aria-hidden className="size-3 shrink-0" />}
      <span className="min-w-0 break-words">
        {!s.gives.includes(s.role) && <span className="font-medium text-fg">{l.role(s.role)} · </span>}
        {sourceText(l, s, groupNames)}
      </span>
      {s.validUntil && <Until at={s.validUntil} />}
    </span>
  );
}

/** The roles held here: those granted as chips, broadest first, then the ones they bring along, muted. */
function RoleChips({ p }: { p: PrincipalAccess }) {
  const l = useAccessLabels();
  const lead = p.roles.filter((r) => !r.implied);
  const implied = p.roles.filter((r) => r.implied).map((r) => l.role(r.role));
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-1">
      {lead.map((r) => (
        <span key={r.role} title={l.roleHint(r.role) || undefined} className="rounded-md bg-accent-soft px-1.5 py-0.5 text-xs font-medium text-accent">
          {l.role(r.role)}
        </span>
      ))}
      {implied.length > 0 && (
        <span className="text-xs text-fg-muted">
          <span aria-hidden>+ {implied.join(", ")}</span>
          <span className="sr-only">{l.t("whoIncludes", { roles: implied.join(", ") })}</span>
        </span>
      )}
    </span>
  );
}

type Manage = {
  can: boolean;
  busy: boolean;
  roles: readonly string[];
  change: (p: PrincipalAccess, g: AccessGrant, role: string) => void;
  remove: (p: PrincipalAccess, g: AccessGrant) => void;
};

/** Every grant behind a row: the role given where, what it gives here, until when; owners change or remove those given here. */
function GrantDetail({ p, id, groupNames, manage }: { p: PrincipalAccess; id: string; groupNames: Names; manage: Manage }) {
  const l = useAccessLabels();
  const name = l.principal(p.principal, groupNames);
  const shareable = p.kind === "user" || p.kind === "group";
  return (
    <div id={id} className="col-span-full mt-1 rounded-lg bg-surface-2 px-3 py-2 @3xl:ms-9">
      <ul className="flex flex-col divide-y divide-line">
        {p.grants.map((g, i) => {
          const Icon = SOURCE_ICON[g.kind];
          const editable = manage.can && shareable && g.kind === "direct" && manage.roles.includes(g.role);
          return (
            <li key={i} className="flex flex-wrap items-center gap-x-2 gap-y-1 py-1.5 text-xs">
              <Icon aria-hidden className="size-3.5 shrink-0 text-fg-subtle" />
              <span className="font-semibold text-fg">{l.role(g.role)}</span>
              <span className="text-fg-muted">{sourceText(l, g, groupNames)}</span>
              <span className="text-fg-muted">· {l.t("whoGives", { roles: g.gives.map(l.role).join(", ") })}</span>
              {g.validUntil && <Until at={g.validUntil} />}
              {editable && (
                <span className="ms-auto flex items-center gap-2">
                  <Select
                    width="auto"
                    className="h-8 text-xs"
                    aria-label={l.t("whoRoleFor", { principal: name })}
                    value={g.role}
                    disabled={manage.busy}
                    onChange={(e) => manage.change(p, g, e.target.value)}
                    options={manage.roles.map((r) => ({ value: r, label: l.role(r) }))}
                  />
                  <Button size="sm" variant="danger" disabled={manage.busy} onClick={() => manage.remove(p, g)} aria-label={l.t("shareRemoveLabel", { role: l.role(g.role), principal: name })}>
                    {l.t("shareRemove")}
                  </Button>
                </span>
              )}
            </li>
          );
        })}
      </ul>
      {p.grants.some((g) => g.kind !== "direct") && <p className="pt-1 text-xs text-fg-muted">{l.t("whoManagedElsewhere")}</p>}
    </div>
  );
}

function Row({ p, groupNames, manage }: { p: PrincipalAccess; groupNames: Names; manage: Manage }) {
  const l = useAccessLabels();
  const [open, setOpen] = useState(false);
  const id = useId();
  const name = l.principal(p.principal, groupNames);
  return (
    <li className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1.5 py-2 @3xl:grid-cols-[auto_minmax(0,14rem)_minmax(0,1fr)_minmax(0,1fr)_auto]">
      <PrincipalMark principal={p.principal} />
      <span className="flex min-w-0 flex-col">
        <span className="truncate text-sm font-medium text-fg" title={name}>{name}</span>
        <span className="text-xs text-fg-muted">{l.t(`kind_${p.kind}`)}</span>
      </span>
      <span className="col-span-2 col-start-2 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 @3xl:contents">
        <span className="min-w-0 @3xl:col-start-3">
          <RoleChips p={p} />
        </span>
        <span className="flex min-w-0 flex-wrap gap-1 @3xl:col-start-4">
          {p.grants.map((g, i) => (
            <SourceChip key={i} s={g} groupNames={groupNames} />
          ))}
        </span>
      </span>
      <IconButton
        label={l.t("whoDetails", { principal: name })}
        icon={ChevronDown}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        onClick={() => setOpen((o) => !o)}
        className={clsx("col-start-3 row-start-1 @3xl:col-start-5 [&>svg]:transition-transform", open && "[&>svg]:rotate-180")}
      />
      {open && <GrantDetail p={p} id={id} groupNames={groupNames} manage={manage} />}
    </li>
  );
}

function Matrix({ list, roles, groupNames }: { list: PrincipalAccess[]; roles: string[]; groupNames: Names }) {
  const l = useAccessLabels();
  return (
    <div className="flex flex-col gap-2">
      <div role="region" aria-label={l.t("whoMatrixLabel")} tabIndex={0} className="overflow-x-auto rounded-lg border border-line">
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr>
              <th scope="col" className="sticky start-0 bg-surface px-3 py-2 text-start text-xs font-semibold text-fg-muted">{l.t("whoColWho")}</th>
              {roles.map((r) => (
                <th key={r} scope="col" title={l.roleHint(r) || undefined} className="whitespace-nowrap px-2 py-2 text-center text-xs font-semibold text-fg-muted">
                  {l.role(r)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-line border-t border-line">
            {list.map((p) => {
              const name = l.principal(p.principal, groupNames);
              return (
                <tr key={p.principal}>
                  <th scope="row" className="sticky start-0 bg-surface px-3 py-1.5 text-start font-medium">
                    <span className="flex min-w-0 items-center gap-2">
                      <PrincipalMark principal={p.principal} size={20} />
                      <span className="max-w-56 truncate text-fg" title={name}>{name}</span>
                    </span>
                  </th>
                  {roles.map((role) => {
                    const held = p.roles.find((r) => r.role === role);
                    if (!held) return <td key={role} />;
                    const Icon = SOURCE_ICON[held.sources[0]!.kind];
                    const sources = held.sources.map((s) => sourceText(l, s, groupNames)).join("; ");
                    return (
                      <td key={role} className="px-2 py-1.5 text-center" title={sources}>
                        <span
                          className={clsx(
                            "inline-flex size-6 items-center justify-center rounded-full",
                            held.implied ? "text-fg-subtle" : "bg-accent text-accent-fg",
                          )}
                        >
                          <Icon aria-hidden className={held.implied ? "size-3" : "size-3.5"} />
                        </span>
                        <span className="sr-only">{l.t(held.implied ? "whoCellImplied" : "whoCellLead", { role: l.role(role), sources })}</span>
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <ul aria-hidden className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-fg-muted">
        {(["direct", "group", "inherited"] as const).map((k) => {
          const Icon = SOURCE_ICON[k];
          return (
            <li key={k} className="inline-flex items-center gap-1">
              <span className="inline-flex size-5 items-center justify-center rounded-full bg-accent text-accent-fg">
                <Icon className="size-3" />
              </span>
              {l.t(k === "direct" ? "legendHere" : k === "group" ? "legendGroup" : "legendInherited")}
            </li>
          );
        })}
        <li className="inline-flex items-center gap-1">
          <Check className="size-3 text-fg-subtle" />
          {l.t("legendImplied")}
        </li>
      </ul>
    </div>
  );
}

function Segmented<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: { value: T; label: ReactNode }[]; onChange: (v: T) => void }) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex max-w-full flex-wrap rounded-lg bg-surface-2 p-0.5">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className={clsx(
            "inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium",
            value === o.value ? "bg-surface text-fg shadow-sm" : "text-fg-muted hover:text-fg",
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

const NO_FILTER: AccessFilter = { role: null, kind: "all", query: "", sort: "role" };

/**
 * Who holds which role on a resource, one row per person, group, service or device: the roles they hold here
 * (implied ones muted) and every grant they come from. A strip of role counts filters the rows; a matrix shows
 * the same as principals by roles. Owners get Share, and can change or remove the roles given here.
 */
export function WhoHasAccess({ resource, label }: { resource: string | null | undefined; label?: string }) {
  const l = useAccessLabels();
  const perms = usePermissions(resource, ["iam.bindings.list", "iam.bindings.set"]);
  const platform = usePlatformPermissions(["iam.groups.list"]);
  const canList = perms.can("iam.bindings.list");
  const access = useResourceAccess(resource, canList);
  const groups = useIamGroups(platform.can("iam.groups.list"));
  const change = useChangeBindings();
  const groupNames = useMemo(() => new Map((groups.data ?? []).map((g) => [g.id, g.display_name || g.id])), [groups.data]);
  const [filter, setFilter] = useState<AccessFilter>(NO_FILTER);
  const [view, setView] = useState<"list" | "matrix">("list");
  const [all, setAll] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [status, setStatus] = useState("");
  const everyone = useMemo(() => (access.data && resource ? accessByPrincipal(access.data.grants, resource) : []), [access.data, resource]);
  const summary = useMemo(() => accessSummary(everyone), [everyone]);
  const nameOf = (p: string) => l.principal(p, groupNames);
  const list = filterAccess(everyone, filter, nameOf);
  const shown = all ? list : list.slice(0, SHOWN);
  const name = label ?? (resource ? l.resource(resource) : "");
  const set = (f: Partial<AccessFilter>) => setFilter((v) => ({ ...v, ...f }));

  const failed = (e: unknown) => setStatus(l.t("shareFailed", { reason: e instanceof Error ? e.message : String(e) }));
  const manage: Manage = {
    can: perms.can("iam.bindings.set"),
    busy: change.isPending,
    roles: resource ? shareableRoles(resource) : [],
    change: async (p, g, role) => {
      if (!resource || role === g.role) return;
      try {
        await change.mutateAsync({ grant: [{ resource, role, principal: p.principal, valid_until: g.validUntil }] });
        await change.mutateAsync({ withdraw: [{ resource, role: g.role, principal: p.principal }] });
        setStatus(l.t("shareGranted", { principal: nameOf(p.principal), role: l.role(role) }));
      } catch (e) {
        failed(e);
      }
    },
    remove: (p, g) =>
      resource &&
      change.mutate(
        { withdraw: [{ resource, role: g.role, principal: p.principal }] },
        { onSuccess: () => setStatus(l.t("shareRemoved", { role: l.role(g.role), principal: nameOf(p.principal) })), onError: failed },
      ),
  };

  const share = (
    <Button size="sm" onClick={() => setSharing(true)} disabled={!manage.can} disabledReason={perms.reason("iam.bindings.set")}>
      <Share2 aria-hidden className="size-4" />
      {l.t("share")}
    </Button>
  );

  let body;
  if (!resource || perms.pending) body = <Loading label={l.t("whoLoading")} />;
  else if (!canList) body = <p className="text-sm text-fg-muted">{l.t("whoHidden")}</p>;
  else if (access.isPending) body = <Loading label={l.t("whoLoading")} />;
  else if (access.isError) body = <ErrorState error={access.error} onRetry={() => access.refetch()} />;
  else if (everyone.length === 0) body = <p className="text-sm text-fg-muted">{l.t("whoNone")}</p>;
  else {
    const kinds: { value: KindFilter; label: ReactNode }[] = (["all", "people", "groups", "machines"] as const)
      .filter((k) => k === "all" || summary.kinds[k] > 0)
      .map((k) => ({
        value: k,
        label: (
          <>
            {l.t(k === "all" ? "kindAll" : k === "people" ? "kindPeople" : k === "groups" ? "kindGroups" : "kindMachines")}
            <span className="tabular-nums text-fg-subtle">{summary.kinds[k]}</span>
          </>
        ),
      }));
    const filtered = filter.role !== null || filter.kind !== "all" || filter.query !== "";
    body = (
      <div className="@container flex flex-col gap-3">
        <ul aria-label={l.t("whoRolesFilter")} className="flex flex-wrap gap-1.5">
          {summary.roles.map((r) => {
            const on = filter.role === r.role;
            return (
              <li key={r.role}>
                <button
                  type="button"
                  aria-pressed={on}
                  title={l.roleHint(r.role) || undefined}
                  onClick={() => set({ role: on ? null : r.role })}
                  className={clsx(
                    "inline-flex h-8 items-center gap-2 rounded-lg border px-2.5 text-xs font-medium transition-colors",
                    on ? "border-accent bg-accent-soft text-accent" : "border-line bg-surface-2 text-fg hover:border-fg-subtle",
                  )}
                >
                  <span aria-hidden>{l.role(r.role)}</span>
                  <span aria-hidden className="type-heading text-sm tabular-nums">{r.count}</span>
                  <span className="sr-only">{l.t("whoRoleLabel", { role: l.role(r.role), count: r.count })}</span>
                </button>
              </li>
            );
          })}
        </ul>
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-0 flex-1 basis-48">
            <Search aria-hidden className="pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-fg-subtle" />
            <Input type="search" aria-label={l.t("whoSearch")} placeholder={l.t("whoSearch")} value={filter.query} onChange={(e) => set({ query: e.target.value })} className="h-8 ps-8 text-sm" />
          </div>
          {kinds.length > 2 && <Segmented label={l.t("whoKindFilter")} value={filter.kind} options={kinds} onChange={(kind) => set({ kind })} />}
          <Select
            width="auto"
            className="h-8 text-xs"
            aria-label={l.t("whoSort")}
            value={filter.sort}
            onChange={(e) => set({ sort: e.target.value as AccessFilter["sort"] })}
            options={[
              { value: "role", label: l.t("whoSortRole") },
              { value: "name", label: l.t("whoSortName") },
            ]}
          />
          <Segmented
            label={l.t("whoView")}
            value={view}
            onChange={setView}
            options={[
              { value: "list", label: <><List aria-hidden className="size-3.5" />{l.t("whoViewList")}</> },
              { value: "matrix", label: <><LayoutGrid aria-hidden className="size-3.5" />{l.t("whoViewMatrix")}</> },
            ]}
          />
        </div>
        <p aria-live="polite" className="flex flex-wrap items-center gap-2 text-xs tabular-nums text-fg-muted">
          {l.t("whoCount", { shown: list.length, total: everyone.length })}
          {filtered && (
            <Button variant="link" onClick={() => setFilter((f) => ({ ...NO_FILTER, sort: f.sort }))}>
              {l.t("whoClear")}
            </Button>
          )}
        </p>
        {list.length === 0 ? (
          <p className="rounded-lg border border-dashed border-line px-3 py-6 text-center text-sm text-fg-muted">{l.t("whoNoMatch")}</p>
        ) : view === "matrix" ? (
          <Matrix list={shown} roles={summary.roles.map((r) => r.role)} groupNames={groupNames} />
        ) : (
          <div>
            <div aria-hidden className="hidden grid-cols-[auto_minmax(0,14rem)_minmax(0,1fr)_minmax(0,1fr)_auto] gap-x-3 border-b border-line pb-1.5 text-xs font-medium text-fg-muted @3xl:grid">
              <span className="w-6" />
              <span>{l.t("whoColWho")}</span>
              <span>{l.t("whoColRoles")}</span>
              <span>{l.t("whoColFrom")}</span>
              <span className="w-8" />
            </div>
            <ul aria-label={l.t("whoTitle")} className="divide-y divide-line">
              {shown.map((p) => (
                <Row key={p.principal} p={p} groupNames={groupNames} manage={manage} />
              ))}
            </ul>
          </div>
        )}
        {list.length > SHOWN && (
          <Button variant="link" className="self-start" onClick={() => setAll((a) => !a)}>
            {all ? l.t("whoShowFewer") : l.t("whoShowAll", { count: list.length })}
          </Button>
        )}
        <p role="status" className={clsx("text-sm empty:hidden", change.isError ? "text-bad" : "text-fg-muted")}>
          {status}
        </p>
      </div>
    );
  }

  return (
    <Container title={l.t("whoTitle")} description={name ? l.t("whoDescription", { resource: name }) : undefined} actions={resource ? share : undefined}>
      {body}
      {sharing && resource && <ShareDialog open onClose={() => setSharing(false)} resource={resource} label={name} grants={access.data?.grants ?? []} />}
    </Container>
  );
}
