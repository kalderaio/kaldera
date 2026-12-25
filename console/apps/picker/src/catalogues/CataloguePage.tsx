/** One catalogue: who can do what in it, its settings and members, and copying, comparing and archiving. */
import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { Check, Minus, Plus, Trash2 } from "lucide-react";
import { useNotify, useT } from "@openkaldera/app-sdk";
import { useIamGroups, usePlatformPermissions } from "@openkaldera/sdk";
import { WhoHasAccess } from "@openkaldera/registry";
import { Alert, Button, Card, CardHeader, Checkbox, ConfirmDialog, Dialog, EmptyState, ErrorState, Field, IconButton, Input, KeyValuePairs, linkButtonClass, Loading, PageHeader, Select, Textarea, Toggle } from "@openkaldera/ui";
import {
  AUTOMATIC_TASKS,
  catalogueInput,
  catalogueResource,
  DEFAULT_TOLERANCE,
  keepsOwner,
  MAIN,
  MEMBER_ROLES,
  settingsInput,
  sourceInput,
  STATUSES,
  useArchiveCatalogue,
  useCatalogueRights,
  useCatalogueDoc,
  useCopyToCatalogue,
  useEventTypes,
  useSetCatalogueMembers,
  useUpdateCatalogue,
  useVolcanoes,
  type Catalogue,
  type CatalogueInput,
  type CatalogueMember,
  type CatalogueRights,
} from "../api";
import { pickerMessages } from "../messages";
import { zonedDate, zonedMidnight } from "../shared/range/range";
import { catalogueName, KindBadge, RightsBadge } from "./CatalogueSwitcher";
import { volcanoesOf, writeStored } from "./current";
import { parseTolerance, toleranceForm } from "./matchData";
import { fdsnwsOk, SourceFields, ToleranceFields } from "./SourceFields";
import { useAppBase, useWho } from "./useCurrentCatalogue";

/** What each role may do, for the role matrix. */
export const ROLE_CAN: Record<(typeof MEMBER_ROLES)[number], ("read" | "pick" | "review" | "manage")[]> = {
  viewer: ["read"],
  analyst: ["read", "pick"],
  reviewer: ["read", "pick", "review"],
  owner: ["read", "pick", "review", "manage"],
};

export function CataloguePage() {
  const t = useT(pickerMessages);
  const { id = "" } = useParams();
  const doc = useCatalogueDoc(id);
  const who = useWho();
  if (doc.isPending) return <Loading label={t("loading")} />;
  if (doc.isError) {
    return (doc.error as { status?: number }).status === 404 ? (
      <EmptyState headingLevel={1} title={t("catalogueNotFound")} description={t("catalogueNotFoundBody")} />
    ) : (
      <ErrorState error={doc.error} onRetry={() => doc.refetch()} />
    );
  }
  return <CatalogueDetail c={doc.data} subject={who.subject} />;
}

function CatalogueDetail({ c, subject }: { c: Catalogue; subject: string }) {
  const t = useT(pickerMessages);
  const rights = useCatalogueRights(c);
  const navigate = useNavigate();
  const base = useAppBase();
  const archive = useArchiveCatalogue(c.id);
  const [confirm, setConfirm] = useState(false);
  const [copying, setCopying] = useState(false);
  const isMain = c.id === MAIN;
  const external = c.kind === "external";
  const name = catalogueName(t, c);
  return (
    <>
      <PageHeader
        title={name}
        description={c.description || undefined}
        actions={
          <>
            <KindBadge kind={c.kind} agency={c.settings.source?.agency} />
            <RightsBadge rights={rights} />
            {!c.archived_at && (
              <Button
                variant="primary"
                onClick={() => {
                  writeStored(subject, c.id);
                  navigate(`${base}/events${isMain ? "" : `?catalogue=${encodeURIComponent(c.id)}`}`);
                }}
              >
                {t("workHere")}
              </Button>
            )}
            {external && rights.review && (
              <Link to="import" relative="path" className={linkButtonClass()}>
                {t("extImportAction")}
              </Link>
            )}
            {!isMain && (
              <Link to={external ? "match" : "compare"} relative="path" className={linkButtonClass()}>
                {t("compareWithMain")}
              </Link>
            )}
            {!isMain && !external && rights.pick && <Button onClick={() => setCopying(true)}>{t("copyFromMain")}</Button>}
            {!isMain && rights.manage && (
              <Button variant={c.archived_at ? "secondary" : "danger"} onClick={() => setConfirm(true)}>
                {c.archived_at ? t("restoreCatalogue") : t("archive")}
              </Button>
            )}
          </>
        }
      />
      {isMain && (
        <div className="mb-[var(--d-gap)]">
          <Alert type="info" header={t("kind_official")}>{t("mainIsOfficial")}</Alert>
        </div>
      )}
      {external && (
        <div className="mb-[var(--d-gap)]">
          <Alert type="info" header={t("kind_external")}>{t("extNeverMerged")}</Alert>
        </div>
      )}

      <div className="grid gap-[var(--d-gap)] xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="flex flex-col gap-[var(--d-gap)]">
          {(!isMain || rights.manage) && <Members c={c} canEdit={rights.manage} />}
          <Details c={c} canEdit={!isMain && rights.manage} />
        </div>
        <div className="flex flex-col gap-[var(--d-gap)]">
          <RoleMatrix role={rights.role} isMain={isMain} />
          {external ? <SourceSettings c={c} canEdit={rights.manage && !c.archived_at} /> : <Settings c={c} canEdit={!isMain && rights.manage} />}
        </div>
      </div>
      <div className="mt-[var(--d-gap)]">
        <WhoHasAccess resource={catalogueResource(c)} label={name} />
      </div>

      <ConfirmDialog
        open={confirm}
        tone={c.archived_at ? "primary" : "destructive"}
        title={t(c.archived_at ? "restoreTitle" : "archiveTitle", { name })}
        description={t(c.archived_at ? "restoreBody" : "archiveBody")}
        confirmLabel={c.archived_at ? t("restoreCatalogue") : t("archive")}
        busy={archive.isPending}
        error={archive.error}
        onCancel={() => {
          archive.reset();
          setConfirm(false);
        }}
        onConfirm={() => archive.mutate(!c.archived_at, { onSuccess: () => setConfirm(false) })}
      />
      {!isMain && !external && <CopyFromMainDialog open={copying} onClose={() => setCopying(false)} c={c} />}
    </>
  );
}

function RoleMatrix({ role, isMain }: { role: CatalogueRights["role"]; isMain: boolean }) {
  const t = useT(pickerMessages);
  const caps = ["read", "pick", "review", "manage"] as const;
  return (
    <Card>
      <CardHeader title={t("roleMatrixLabel")} description={role ? t("yourRole", { role: t(`role_${role}`) }) : undefined} />
      <div className="overflow-x-auto p-[min(1rem,var(--d-pad))]">
        <table aria-label={t("roleMatrixLabel")} className="w-full border-separate border-spacing-0.5 text-xs">
          <thead>
            <tr>
              <th scope="col" className="sr-only">{t("memberRole")}</th>
              {caps.map((k) => (
                <th key={k} scope="col" className="px-1.5 py-1 text-center font-medium text-fg-muted">{t(`can_${k}`)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {MEMBER_ROLES.map((r) => (
              <tr key={r} className={r === role ? "outline-2 outline-accent" : ""}>
                <th scope="row" className={`whitespace-nowrap px-2 py-1.5 text-start font-semibold ${r === role ? "text-accent" : "text-fg"}`}>
                  {t(`role_${r}`)}
                </th>
                {caps.map((k) => {
                  const yes = ROLE_CAN[r].includes(k) && !(isMain && k === "manage");
                  return (
                    <td key={k} className={`h-8 rounded-md text-center ${yes ? "bg-ok-soft text-ok" : "bg-surface-2 text-fg-subtle"}`}>
                      {yes ? <Check aria-label={t(`can_${k}`)} className="mx-auto size-4" /> : <Minus aria-hidden className="mx-auto size-3.5" />}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

function Details({ c, canEdit }: { c: Catalogue; canEdit: boolean }) {
  const t = useT(pickerMessages);
  const volcanoes = useVolcanoes();
  const update = useUpdateCatalogue(c.id);
  const [form, setForm] = useState<CatalogueInput>(() => catalogueInput(c));
  useEffect(() => setForm(catalogueInput(c)), [c]);
  const names = c.volcanoes.map((id) => volcanoes.data?.find((v) => v.id === id)?.display_name ?? id);
  if (!canEdit) {
    return (
      <Card>
        <CardHeader title={t("detailsTitle")} />
        <div className="p-[min(1rem,var(--d-pad))]">
          <KeyValuePairs
            columns={2}
            items={[
              { label: t("catalogueId"), value: <code className="font-mono text-xs">{c.id}</code> },
              { label: t("ownerLabel"), value: c.members.filter((m) => m.role === "owner").map((m) => m.id).join(", ") || "—" },
              { label: t("catalogueVolcanoes"), value: names.length ? names.join(", ") : t("allVolcanoes") },
              { label: t("visibility"), value: t(`visibility_${c.visibility}`) },
            ]}
          />
          {c.created_by && <p className="mt-[var(--d-gap-s)] text-xs text-fg-muted">{t("createdBy", { who: c.created_by })}</p>}
        </div>
      </Card>
    );
  }
  return (
    <Card>
      <CardHeader title={t("detailsTitle")} />
      <form
        className="grid gap-[var(--d-gap)] p-[min(1rem,var(--d-pad))] sm:grid-cols-2"
        onSubmit={(e) => {
          e.preventDefault();
          update.mutate({ ...form, settings: settingsInput(c) });
        }}
      >
        <Field label={t("catalogueName")}>
          <Input value={form.display_name} required maxLength={200} onChange={(e) => setForm({ ...form, display_name: e.target.value })} />
        </Field>
        <Field label={t("visibility")}>
          <Select value={form.visibility} onChange={(e) => setForm({ ...form, visibility: e.target.value as CatalogueInput["visibility"] })} options={(["members", "platform"] as const).map((v) => ({ value: v, label: t(`visibility_${v}`) }))} />
        </Field>
        <fieldset className="sm:col-span-2">
          <legend className="mb-1.5 text-xs font-medium text-fg">{t("catalogueVolcanoes")}</legend>
          <div className="flex flex-wrap gap-x-[var(--d-gap)] gap-y-1">
            {(volcanoes.data ?? []).map((v) => (
              <Checkbox key={v.id} checked={form.volcanoes.includes(v.id)} onChange={(on) => setForm((f) => ({ ...f, volcanoes: on ? [...f.volcanoes, v.id] : f.volcanoes.filter((x) => x !== v.id) }))}>
                {v.display_name}
              </Checkbox>
            ))}
          </div>
        </fieldset>
        <div className="sm:col-span-2">
          <Field label={t("catalogueDescription")}>
            <Textarea value={form.description} maxLength={4000} onChange={(e) => setForm({ ...form, description: e.target.value })} />
          </Field>
        </div>
        <div className="flex items-center justify-end gap-[var(--d-gap-s)] sm:col-span-2">
          {update.isError && <ErrorState error={update.error} />}
          {update.isSuccess && <span role="status" className="text-sm text-ok">{t("saved")}</span>}
          <Button type="submit" loading={update.isPending}>{t("saveChanges")}</Button>
        </div>
      </form>
    </Card>
  );
}

function Settings({ c, canEdit }: { c: Catalogue; canEdit: boolean }) {
  const t = useT(pickerMessages);
  const update = useUpdateCatalogue(c.id);
  const on = new Set(c.id === MAIN ? AUTOMATIC_TASKS : c.settings.automatic);
  return (
    <Card>
      <CardHeader title={t("settingsTitle")} description={t("settingsDescription")} />
      <div className="flex flex-col gap-[var(--d-gap-s)] p-[min(1rem,var(--d-pad))]">
        {AUTOMATIC_TASKS.map((task) => (
          <Toggle
            key={task}
            checked={on.has(task)}
            disabled={!canEdit || update.isPending}
            description={canEdit ? undefined : t("ownersOnly")}
            onChange={(v) => {
              const next = AUTOMATIC_TASKS.filter((x) => (x === task ? v : on.has(x)));
              update.mutate({ ...catalogueInput(c), settings: { automatic: next } });
            }}
          >
            {t(`automatic_${task}`)}
          </Toggle>
        ))}
        {update.isError && <ErrorState error={update.error} />}
      </div>
    </Card>
  );
}

function SourceSettings({ c, canEdit }: { c: Catalogue; canEdit: boolean }) {
  const t = useT(pickerMessages);
  const update = useUpdateCatalogue(c.id);
  const initial = () => ({ source: c.settings.source ?? { agency: "", fdsnws: "", description: "" }, tolerance: toleranceForm(c.settings.match ?? DEFAULT_TOLERANCE) });
  const [form, setForm] = useState(initial);
  useEffect(() => setForm(initial()), [c]); // eslint-disable-line react-hooks/exhaustive-deps
  const match = parseTolerance(form.tolerance);
  const ok = !!form.source.agency.trim() && fdsnwsOk(form.source.fdsnws) && !!match;
  return (
    <Card>
      <CardHeader title={t("extSourceTitle")} description={t("extSourceDescriptionCard")} />
      <form
        className="grid gap-[var(--d-gap)] p-[min(1rem,var(--d-pad))] sm:grid-cols-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (match) update.mutate({ ...catalogueInput(c), settings: { automatic: [], source: sourceInput(form.source), match } });
        }}
      >
        <SourceFields value={form.source} disabled={!canEdit} onChange={(source) => setForm((f) => ({ ...f, source }))} />
        <div className="sm:col-span-2">
          <ToleranceFields value={form.tolerance} disabled={!canEdit} onChange={(tolerance) => setForm((f) => ({ ...f, tolerance }))} />
        </div>
        {canEdit ? (
          <div className="flex items-center justify-end gap-[var(--d-gap-s)] sm:col-span-2">
            {update.isError && <ErrorState error={update.error} />}
            {update.isSuccess && <span role="status" className="text-sm text-ok">{t("saved")}</span>}
            <Button type="submit" loading={update.isPending} disabled={!ok}>{t("saveChanges")}</Button>
          </div>
        ) : (
          <p className="text-xs text-fg-muted sm:col-span-2">{t("ownersOnly")}</p>
        )}
      </form>
    </Card>
  );
}

type Row = CatalogueMember & { key: number; until: string };

const rowOf = (m: CatalogueMember, key: number): Row => ({ ...m, key, until: m.expires_at ? zonedDate(Date.parse(m.expires_at), Intl.DateTimeFormat().resolvedOptions().timeZone) : "" });

/** The end of a local day as an instant, or null for none. */
function endOfDay(date: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(y, m - 1, d, 23, 59, 59).toISOString();
}

function Members({ c, canEdit }: { c: Catalogue; canEdit: boolean }) {
  const t = useT(pickerMessages);
  const save = useSetCatalogueMembers(c.id);
  const platform = usePlatformPermissions(["iam.groups.list"]);
  const groups = useIamGroups(canEdit && platform.can("iam.groups.list"));
  const [rows, setRows] = useState<Row[]>(() => c.members.map(rowOf));
  const [next, setNext] = useState(c.members.length);
  useEffect(() => setRows(c.members.map(rowOf)), [c.members]);
  const groupOptions = groups.isSuccess ? groups.data.map((g) => ({ value: g.id, label: g.display_name || g.id })) : null;
  const patch = (key: number, p: Partial<Row>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...p } : r)));
  const owned = keepsOwner(c.id, rows.map((r) => ({ role: r.role, expires_at: endOfDay(r.until) })));
  const valid = rows.every((r) => r.id.trim()) && owned;
  return (
    <Card>
      <CardHeader title={t("membersTitle")} description={t("membersDescription")} />
      <div className="p-[min(1rem,var(--d-pad))]">
        {rows.length === 0 && <p className="mb-[var(--d-gap-s)] text-sm text-fg-muted">{t("noMembers")}</p>}
        <ul className="flex flex-col gap-2">
          {rows.map((r) => (
            <li key={r.key} className="grid items-end gap-2 sm:grid-cols-[8rem_minmax(0,1fr)_9rem_10rem_auto]">
              <Field label={t("memberKind")}>
                <Select disabled={!canEdit} value={r.kind} onChange={(e) => patch(r.key, { kind: e.target.value as CatalogueMember["kind"], id: "" })} options={(["user", "group"] as const).map((k) => ({ value: k, label: t(`memberKind_${k}`) }))} />
              </Field>
              <Field label={r.kind === "user" ? t("memberIdUser") : t("memberIdGroup")}>
                {r.kind === "group" && groupOptions ? (
                  <Select disabled={!canEdit} value={r.id} placeholder="" onChange={(e) => patch(r.key, { id: e.target.value })} options={groupOptions.some((o) => o.value === r.id) || !r.id ? groupOptions : [{ value: r.id, label: r.id }, ...groupOptions]} />
                ) : (
                  <Input disabled={!canEdit} type={r.kind === "user" ? "email" : "text"} value={r.id} onChange={(e) => patch(r.key, { id: e.target.value.trim() })} />
                )}
              </Field>
              <Field label={t("memberRole")}>
                <Select disabled={!canEdit} value={r.role} onChange={(e) => patch(r.key, { role: e.target.value as CatalogueMember["role"] })} options={MEMBER_ROLES.map((x) => ({ value: x, label: t(`role_${x}`) }))} />
              </Field>
              <Field label={t("memberUntil")}>
                <Input disabled={!canEdit} type="date" value={r.until} onChange={(e) => patch(r.key, { until: e.target.value })} />
              </Field>
              {canEdit && <IconButton variant="ghost" icon={Trash2} label={t("removeMember", { id: r.id || t(`memberKind_${r.kind}`) })} onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))} />}
            </li>
          ))}
        </ul>
        {canEdit && (
          <div className="mt-[var(--d-gap-s)] flex flex-wrap items-center justify-between gap-2 border-t border-line pt-[min(0.75rem,var(--d-pad))]">
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setRows((rs) => [...rs, { kind: "user", id: "", role: "analyst", expires_at: null, key: next, until: "" }]);
                setNext((n) => n + 1);
              }}
            >
              <Plus aria-hidden className="size-4" />
              {t("addMember")}
            </Button>
            <div className="flex flex-wrap items-center gap-[var(--d-gap-s)]">
              {!owned && <span role="alert" className="text-sm text-bad">{t("needOwner")}</span>}
              {save.isError && <ErrorState error={save.error} />}
              {save.isSuccess && <span role="status" className="text-sm text-ok">{t("saved")}</span>}
              <Button loading={save.isPending} disabled={!valid} onClick={() => save.mutate(rows.map(({ kind, id, role, until }) => ({ kind, id, role, expires_at: endOfDay(until) })))}>
                {t("saveMembers")}
              </Button>
            </div>
          </div>
        )}
      </div>
    </Card>
  );
}

function CopyFromMainDialog({ open, onClose, c }: { open: boolean; onClose: () => void; c: Catalogue }) {
  const t = useT(pickerMessages);
  const notify = useNotify();
  const types = useEventTypes();
  const volcanoes = useVolcanoes();
  const covered = volcanoesOf(volcanoes.data, c);
  const copy = useCopyToCatalogue();
  const [volcano, setVolcano] = useState("");
  const v = covered.find((x) => x.id === volcano) ?? covered[0];
  const tz = v?.timezone ?? "UTC";
  const today = zonedDate(Date.now(), tz);
  const [from, setFrom] = useState(() => zonedDate(Date.now() - 7 * 86_400_000, "UTC"));
  const [to, setTo] = useState(today);
  const [picked, setPicked] = useState<string[]>([]);
  const [statuses, setStatuses] = useState<string[]>(["confirmed", "reviewed", "final"]);
  const toggle = (list: string[], set: (v: string[]) => void, x: string, on: boolean) => set(on ? [...list, x] : list.filter((y) => y !== x));
  const close = () => {
    copy.reset();
    onClose();
  };
  const ok = !!v && from <= to;
  return (
    <Dialog
      open={open}
      onClose={close}
      title={t("copyFromMainTitle")}
      description={t("copyFromMainBody")}
      footer={
        <>
          <Button variant="ghost" onClick={close}>{t("cancel")}</Button>
          <Button
            variant="primary"
            loading={copy.isPending}
            disabled={!ok}
            onClick={() =>
              copy.mutate(
                {
                  target: c.id,
                  request: {
                    from_catalogue: MAIN,
                    filter: { volcano: v!.id, types: picked, statuses, start: new Date(zonedMidnight(from, tz)).toISOString(), end: new Date(zonedMidnight(to, tz) + 86_400_000).toISOString() },
                  },
                },
                {
                  onSuccess: (ids) => {
                    notify({ type: "success", header: t("copiedCount", { count: ids.length }), content: c.display_name || c.id });
                    close();
                  },
                },
              )
            }
          >
            {t("copyRun")}
          </Button>
        </>
      }
    >
      <div className="grid gap-[var(--d-gap)] sm:grid-cols-2">
        {covered.length > 1 && (
          <div className="sm:col-span-2">
            <Field label={t("copyVolcano")}>
              <Select value={v?.id ?? ""} onChange={(e) => setVolcano(e.target.value)} options={covered.map((x) => ({ value: x.id, label: x.display_name }))} />
            </Field>
          </div>
        )}
        <Field label={t("copyFrom")}>
          <Input type="date" value={from} max={today} onChange={(e) => setFrom(e.target.value)} />
        </Field>
        <Field label={t("copyTo")}>
          <Input type="date" value={to} max={today} onChange={(e) => setTo(e.target.value)} />
        </Field>
        <fieldset className="sm:col-span-2">
          <legend className="mb-1.5 text-xs font-medium text-fg">{t("copyTypes")}</legend>
          <div className="flex flex-wrap gap-x-[var(--d-gap)] gap-y-1">
            {(types.data ?? []).filter((x) => x.active).map((x) => (
              <Checkbox key={x.code} checked={picked.includes(x.code)} onChange={(on) => toggle(picked, setPicked, x.code, on)}>{x.code}</Checkbox>
            ))}
          </div>
          {picked.length === 0 && <p className="mt-1 text-xs text-fg-muted">{t("copyAllTypes")}</p>}
        </fieldset>
        <fieldset className="sm:col-span-2">
          <legend className="mb-1.5 text-xs font-medium text-fg">{t("copyStatuses")}</legend>
          <div className="flex flex-wrap gap-x-[var(--d-gap)] gap-y-1">
            {STATUSES.map((s) => (
              <Checkbox key={s} checked={statuses.includes(s)} onChange={(on) => toggle(statuses, setStatuses, s, on)}>{t(`status.${s}` as "status.final")}</Checkbox>
            ))}
          </div>
        </fieldset>
        {copy.isError && <div className="sm:col-span-2"><ErrorState error={copy.error} /></div>}
      </div>
    </Dialog>
  );
}
