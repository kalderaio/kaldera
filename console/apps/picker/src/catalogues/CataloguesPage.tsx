/** Every catalogue the caller can read, as cards; and making a new one. */
import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { Plus, Users } from "lucide-react";
import { useQueries } from "@tanstack/react-query";
import { z } from "zod";
import { formatNumber, formatRelative, useT } from "@openkaldera/app-sdk";
import { apiFetch, usePlatformPermissions } from "@openkaldera/sdk";
import { Badge, Button, Card, Checkbox, Dialog, EmptyState, ErrorState, Field, Input, Loading, PageHeader, Select, Textarea, Toggle } from "@openkaldera/ui";
import { DEFAULT_TOLERANCE, eventsUrl, sourceInput, useCataloguesRights, MAIN, useCatalogues, useCreateCatalogue, useVolcanoes, type Catalogue, type CatalogueInput, type CatalogueRights, type ExternalSource, type Volcano } from "../api";
import { pickerMessages } from "../messages";
import { catalogueName, KIND_ICON, KindBadge, RightsBadge } from "./CatalogueSwitcher";
import { volcanoesOf, writeStored } from "./current";
import { parseTolerance, toleranceForm } from "./matchData";
import { fdsnwsOk, SourceFields, ToleranceFields } from "./SourceFields";
import { useAppBase, useWho, type Who } from "./useCurrentCatalogue";

const YEAR = 365 * 86_400_000;

export function CataloguesPage() {
  const t = useT(pickerMessages);
  const who = useWho();
  const [archived, setArchived] = useState(false);
  const q = useCatalogues(archived);
  const volcanoes = useVolcanoes();
  const [creating, setCreating] = useState(false);
  const platform = usePlatformPermissions(["events.catalogues.create"]);
  const list = [...(q.data ?? [])].sort((a, b) => (a.id === MAIN ? -1 : b.id === MAIN ? 1 : Number(!!a.archived_at) - Number(!!b.archived_at) || a.display_name.localeCompare(b.display_name)));
  const rightsOf = useCataloguesRights(list);
  return (
    <>
      <PageHeader
        title={t("cataloguesTitle")}
        description={t("cataloguesDescription")}
        actions={
          <>
            <Toggle checked={archived} onChange={setArchived}>{t("showArchived")}</Toggle>
            <Button variant="primary" onClick={() => setCreating(true)} disabledReason={platform.reason("events.catalogues.create")}>
              <Plus aria-hidden className="size-4" />
              {t("createCatalogue")}
            </Button>
          </>
        }
      />
      {q.isPending ? (
        <Loading label={t("loading")} />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : (
        <>
          <ul className="grid gap-[var(--d-gap)] md:grid-cols-2 xl:grid-cols-3">
            {list.map((c) => (
              <li key={c.id}>
                <CatalogueCard c={c} who={who} rights={rightsOf(c)} volcanoes={volcanoes.data ?? []} />
              </li>
            ))}
          </ul>
          {list.filter((c) => c.id !== MAIN).length === 0 && (
            <Card className="mt-[var(--d-gap)]">
              <EmptyState title={t("cataloguesEmpty")} description={t("cataloguesEmptyBody")} />
            </Card>
          )}
        </>
      )}
      <CreateCatalogueDialog open={creating} onClose={() => setCreating(false)} volcanoes={volcanoes.data ?? []} />
    </>
  );
}

/** Events of the last year and the newest one, over the volcanoes a catalogue covers. */
function useCatalogueActivity(c: Catalogue, volcanoes: Volcano[]) {
  const end = Math.ceil(Date.now() / 3_600_000) * 3_600_000;
  const body = z.object({ events: z.array(z.object({ time: z.string() })).nullish(), total: z.number().nullish() });
  const results = useQueries({
    queries: volcanoesOf(volcanoes, c).map((v) => ({
      queryKey: ["events", "list", "activity", c.id, v.id, end],
      queryFn: () => apiFetch(eventsUrl({ volcano: v.id, catalogue: c.id, start: end - YEAR, end, limit: 1, total: true }), body),
      staleTime: 300_000,
    })),
  });
  if (results.length === 0 || results.some((r) => r.isError)) return null;
  if (results.some((r) => !r.data)) return undefined;
  const total = results.reduce((n, r) => n + (r.data?.total ?? r.data?.events?.length ?? 0), 0);
  const last = results.map((r) => r.data?.events?.[0]?.time).filter((x): x is string => !!x).sort().pop() ?? null;
  return { total, last };
}

function CatalogueCard({ c, who, rights, volcanoes }: { c: Catalogue; who: Who; rights: CatalogueRights; volcanoes: Volcano[] }) {
  const t = useT(pickerMessages);
  const base = useAppBase();
  const navigate = useNavigate();
  const activity = useCatalogueActivity(c, volcanoes);
  const Icon = KIND_ICON[c.kind];
  const names = c.volcanoes.length === 0 ? [t("allVolcanoes")] : c.volcanoes.map((id) => volcanoes.find((v) => v.id === id)?.display_name ?? id);
  const name = catalogueName(t, c);
  return (
    <Card className={`flex h-full flex-col gap-[var(--d-gap-s)] p-[min(1rem,var(--d-pad))] ${c.archived_at ? "opacity-75" : ""}`}>
      <div className="flex items-start gap-[var(--d-gap-s)]">
        <span aria-hidden className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-surface-2 text-fg-muted">
          <Icon className="size-5" />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="type-subheading break-words text-fg">
            <Link to={`${base}/catalogues/${encodeURIComponent(c.id)}`} aria-label={t("openCatalogue", { name })} className="hover:underline">
              {name}
            </Link>
          </h2>
          <p className="truncate text-xs text-fg-muted">{names.join(", ")}</p>
        </div>
        <KindBadge kind={c.kind} agency={c.settings.source?.agency} />
      </div>
      {c.description && <p className="line-clamp-2 text-sm text-fg-muted">{c.description}</p>}
      <dl className="grid grid-cols-2 gap-2 text-sm">
        <div>
          <dt className="sr-only">{t("navEvents")}</dt>
          <dd className="type-figure text-xl text-fg">{activity ? formatNumber(activity.total) : "–"}</dd>
          <dd className="text-xs text-fg-muted">{activity ? t("eventCount", { count: activity.total }) : activity === null ? t("eventCountUnknown") : t("loading")}</dd>
        </div>
        <div>
          <dt className="sr-only">{t("membersTitle")}</dt>
          <dd className="inline-flex items-center gap-1.5 text-fg">
            <Users aria-hidden className="size-4 text-fg-subtle" />
            {c.id === MAIN ? "—" : t("memberCount", { count: c.members.length })}
          </dd>
          <dd className="text-xs text-fg-muted">{activity?.last ? t("lastEvent", { time: formatRelative(activity.last) }) : activity ? t("noEventsYet") : ""}</dd>
        </div>
      </dl>
      <div className="mt-auto flex flex-wrap items-center gap-2 border-t border-line pt-[min(0.75rem,var(--d-pad))]">
        <RightsBadge rights={rights} />
        {c.archived_at && <Badge tone="warn">{t("archivedBadge")}</Badge>}
        {rights.read && !c.archived_at && (
          <Button
            size="sm"
            variant="ghost"
            className="ms-auto"
            onClick={() => {
              writeStored(who.subject, c.id);
              navigate(`${base}/events${c.id === MAIN ? "" : `?catalogue=${encodeURIComponent(c.id)}`}`);
            }}
          >
            {t("workHere")}
          </Button>
        )}
      </div>
    </Card>
  );
}

export function CreateCatalogueDialog({ open, onClose, volcanoes }: { open: boolean; onClose: () => void; volcanoes: Volcano[] }) {
  const t = useT(pickerMessages);
  const navigate = useNavigate();
  const base = useAppBase();
  const create = useCreateCatalogue();
  const empty: CatalogueInput = { id: "", display_name: "", kind: "training", volcanoes: [], description: "", visibility: "members", settings: { automatic: [] } };
  const [form, setForm] = useState<CatalogueInput>(empty);
  const emptySource: ExternalSource = { agency: "", fdsnws: "", description: "" };
  const [source, setSource] = useState(emptySource);
  const [tolerance, setTolerance] = useState(() => toleranceForm(DEFAULT_TOLERANCE));
  const external = form.kind === "external";
  const match = parseTolerance(tolerance);
  const externalOk = !external || (!!source.agency.trim() && fdsnwsOk(source.fdsnws) && !!match);
  const close = () => {
    setForm(empty);
    setSource(emptySource);
    setTolerance(toleranceForm(DEFAULT_TOLERANCE));
    create.reset();
    onClose();
  };
  const toggleVolcano = (id: string, on: boolean) => setForm((f) => ({ ...f, volcanoes: on ? [...f.volcanoes, id] : f.volcanoes.filter((v) => v !== id) }));
  const idOk = !form.id || /^[a-z0-9][a-z0-9-]{0,62}$/.test(form.id);
  return (
    <Dialog
      open={open}
      onClose={close}
      title={t("createCatalogueTitle")}
      footer={
        <>
          <Button variant="ghost" onClick={close}>{t("cancel")}</Button>
          <Button
            variant="primary"
            form="create-catalogue"
            type="submit"
            loading={create.isPending}
            disabled={!form.display_name.trim() || !idOk || !externalOk}
          >
            {t("create")}
          </Button>
        </>
      }
    >
      <form
        id="create-catalogue"
        className="grid gap-[var(--d-gap)] sm:grid-cols-2"
        onSubmit={(e) => {
          e.preventDefault();
          const settings = external && match ? { automatic: [], source: sourceInput(source), match } : form.settings;
          create.mutate({ ...form, id: form.id || undefined, display_name: form.display_name.trim(), settings }, { onSuccess: (c) => { close(); navigate(`${base}/catalogues/${encodeURIComponent(c.id)}`); } });
        }}
      >
        <Field label={t("catalogueName")}>
          <Input value={form.display_name} required maxLength={200} onChange={(e) => setForm({ ...form, display_name: e.target.value })} />
        </Field>
        <Field label={t("catalogueId")} hint={t("catalogueIdHint")} error={idOk ? null : t("catalogueIdHint")}>
          <Input value={form.id} maxLength={63} onChange={(e) => setForm({ ...form, id: e.target.value.toLowerCase() })} />
        </Field>
        <Field label={t("catalogueKind")}>
          <Select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value as CatalogueInput["kind"] })} options={(["training", "research", "external"] as const).map((k) => ({ value: k, label: t(`kind_${k}`) }))} />
        </Field>
        <Field label={t("visibility")}>
          <Select value={form.visibility} onChange={(e) => setForm({ ...form, visibility: e.target.value as CatalogueInput["visibility"] })} options={(["members", "platform"] as const).map((v) => ({ value: v, label: t(`visibility_${v}`) }))} />
        </Field>
        <fieldset className="sm:col-span-2">
          <legend className="mb-1.5 text-xs font-medium text-fg">{t("catalogueVolcanoes")}</legend>
          <div className="flex flex-wrap gap-x-[var(--d-gap)] gap-y-1">
            {volcanoes.map((v) => (
              <Checkbox key={v.id} checked={form.volcanoes.includes(v.id)} onChange={(on) => toggleVolcano(v.id, on)}>{v.display_name}</Checkbox>
            ))}
          </div>
          {form.volcanoes.length === 0 && <p className="mt-1 text-xs text-fg-muted">{t("allVolcanoes")}</p>}
        </fieldset>
        <div className="sm:col-span-2">
          <Field label={t("catalogueDescription")}>
            <Textarea value={form.description} maxLength={4000} onChange={(e) => setForm({ ...form, description: e.target.value })} />
          </Field>
        </div>
        {external && (
          <fieldset className="grid gap-[var(--d-gap)] rounded-lg border border-line p-[min(0.75rem,var(--d-pad))] sm:col-span-2 sm:grid-cols-2">
            <legend className="px-1 text-xs font-semibold text-fg">{t("extSourceTitle")}</legend>
            <p className="text-xs text-fg-muted sm:col-span-2">{t("extCreateNote")}</p>
            <SourceFields value={source} onChange={setSource} />
            <div className="sm:col-span-2">
              <ToleranceFields value={tolerance} onChange={setTolerance} />
            </div>
          </fieldset>
        )}
        {create.isError && <div className="sm:col-span-2"><ErrorState error={create.error} /></div>}
      </form>
    </Dialog>
  );
}
