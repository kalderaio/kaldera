import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { clsx } from "clsx";
import { ChevronRight, Download, Plus, Search, Trash2, Upload, Users, X } from "lucide-react";
import { useNotify } from "@openkaldera/app-sdk";
import { Button, buttonClass, ConfirmDialog, EmptyState, ErrorState, errorSummary, inputClass, Loading, PageHeader, Pager, Select, usePaged } from "@openkaldera/ui";
import { useBatchDelete, useBatchGroups, useContacts, useDuplicates, useGroups, useOrganisations } from "../api/hooks";
import { CHANNEL_KINDS, type ChannelKind, type Contact, type Group, type Organisation } from "../api/schemas";
import { isMember, missingAddress, missingConsent } from "../model/audience";
import { download, toCsv } from "../model/csv";
import { displayAddress } from "../model/address";
import { usePerms } from "../shared/perms";
import { Avatar, GroupChip, GroupDot } from "../shared/ui";
import { useBT } from "../text";
import { ContactForm } from "./ContactForm";
import { ReachIcons, reachOf, ReachStrip } from "./consent";

const QUALITY = ["missing_consent", "no_address", "opted_out"] as const;
type Quality = (typeof QUALITY)[number];
type Sort = "name" | "organisation" | "updated";

export function ContactsPage() {
  const t = useBT();
  const perms = usePerms();
  const contacts = useContacts();
  const groups = useGroups();
  const orgs = useOrganisations();
  const dups = useDuplicates();
  const [params, setParams] = useSearchParams();
  const [creating, setCreating] = useState(false);
  const q = params.get("q") ?? "";
  const group = params.get("group") ?? "";
  const quality = (params.get("quality") ?? "") as Quality | "";
  const channel = (params.get("channel") ?? "") as ChannelKind | "";
  const sort = (params.get("sort") ?? "name") as Sort;
  const setParam = (k: string, v: string) =>
    setParams(
      (p) => {
        const n = new URLSearchParams(p);
        if (v) n.set(k, v);
        else n.delete(k);
        return n;
      },
      { replace: true },
    );

  const failed = [contacts, groups, orgs].find((x) => x.isError);
  const all = contacts.data ?? [];
  const orgMap = useMemo(() => new Map((orgs.data ?? []).map((o) => [o.id, o])), [orgs.data]);
  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const g = (groups.data ?? []).find((x) => x.id === group);
    const list = all.filter((c) => {
      if (g && !isMember(c, g, orgMap)) return false;
      if (quality === "missing_consent" && !missingConsent(c)) return false;
      if (quality === "no_address" && !missingAddress(c)) return false;
      if (quality === "opted_out" && !CHANNEL_KINDS.some((k) => c.consent[k]?.status === "opted_out")) return false;
      if (channel && reachOf(c, channel) === "none") return false;
      if (!needle) return true;
      return [c.display_name, c.organisation_name, c.role, c.region, ...c.emails.map((e) => e.address), ...c.phones.map((p) => p.number), c.whatsapp, c.telegram].join(" ").toLowerCase().includes(needle);
    });
    const key = (c: Contact) => (sort === "organisation" ? `${c.organisation_name}\u0000${c.display_name}` : sort === "updated" ? "" : c.display_name);
    return sort === "updated" ? [...list].sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at)) : [...list].sort((a, b) => key(a).localeCompare(key(b)));
  }, [all, q, group, quality, channel, sort, groups.data, orgMap]);

  const exportCsv = () => {
    const gname = new Map((groups.data ?? []).map((g) => [g.id, g.display_name]));
    const head = ["name", "organisation", "role", "region", "language", "phone", "phone_2", "email", "email_2", "whatsapp", "telegram", "groups", ...CHANNEL_KINDS.map((k) => `consent_${k}`), "notes"];
    const rows = filtered.map((c) => [
      c.display_name,
      c.organisation_name,
      c.role,
      c.region,
      c.language,
      c.phones[0] ? displayAddress("sms", c.phones[0].number) : "",
      c.phones[1] ? displayAddress("sms", c.phones[1].number) : "",
      c.emails[0]?.address ?? "",
      c.emails[1]?.address ?? "",
      c.whatsapp ? displayAddress("whatsapp", c.whatsapp) : "",
      c.telegram,
      c.groups.map((g) => gname.get(g) ?? g).join("; "),
      ...CHANNEL_KINDS.map((k) => c.consent[k]?.status ?? ""),
      c.notes,
    ]);
    download(`contacts-${new Date().toISOString().slice(0, 10)}.csv`, toCsv([head, ...rows]));
  };

  return (
    <>
      <PageHeader
        title={t("contactsTitle")}
        description={t("contactsDescription")}
        actions={
          <>
            <Button variant="ghost" onClick={exportCsv} disabled={!filtered.length}>
              <Download aria-hidden className="size-4" />
              {t("export")}
            </Button>
            {perms.can("broadcast.contacts.update") && (
              <>
                <Link to="/broadcast/contacts/import" className={buttonClass("secondary")}>
                  <Upload aria-hidden className="size-4" />
                  {t("importContacts")}
                </Link>
                <Button variant="primary" onClick={() => setCreating(true)}>
                  <Plus aria-hidden className="size-4" />
                  {t("newContact")}
                </Button>
              </>
            )}
          </>
        }
      />
      {failed ? (
        <ErrorState error={failed.error} onRetry={() => failed.refetch()} />
      ) : !contacts.data || !groups.data || !orgs.data ? (
        <Loading />
      ) : (
        <div className="flex flex-col gap-4">
          <section aria-label={t("reachTitle")} className="rounded-xl border border-line bg-surface px-5 py-3 shadow-card">
            <ReachStrip contacts={filtered} title={t("reachTitle")} />
          </section>
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-[15rem_minmax(0,1fr)]">
            <GroupSidebar duplicates={dups.data?.length ?? 0} contacts={all} groups={groups.data} orgs={orgMap} value={group} quality={quality} onGroup={(g) => setParam("group", g)} onQuality={(v) => setParam("quality", v)} />
            <ContactList
              contacts={filtered}
              total={all.length}
              groups={groups.data}
              q={q}
              onQ={(v) => setParam("q", v)}
              channel={channel}
              onChannel={(v) => setParam("channel", v)}
              sort={sort}
              onSort={(v) => setParam("sort", v === "name" ? "" : v)}
              group={group}
              quality={quality}
              onQuality={(v) => setParam("quality", v)}
              duplicates={dups.data?.length ?? 0}
              onGroup={(g) => setParam("group", g)}
              filtered={!!(q || group || quality || channel)}
              onClear={() => setParams(new URLSearchParams(), { replace: true })}
            />
          </div>
        </div>
      )}
      <ContactForm open={creating} contact={null} onClose={() => setCreating(false)} />
    </>
  );
}

function GroupSidebar({
  duplicates,
  contacts,
  groups,
  orgs,
  value,
  quality,
  onGroup,
  onQuality,
}: {
  duplicates: number;
  contacts: Contact[];
  groups: Group[];
  orgs: Map<string, Organisation>;
  value: string;
  quality: Quality | "";
  onGroup: (id: string) => void;
  onQuality: (q: Quality | "") => void;
}) {
  const t = useBT();
  const item = (active: boolean) =>
    clsx("flex w-full items-center gap-2 rounded-lg px-3 py-1.5 text-start text-sm max-lg:min-h-11", active ? "bg-accent-soft font-semibold text-accent" : "text-fg hover:bg-surface-2");
  const qualityCount = (k: Quality) =>
    contacts.filter((c) => (k === "missing_consent" ? missingConsent(c) : k === "no_address" ? missingAddress(c) : CHANNEL_KINDS.some((ch) => c.consent[ch]?.status === "opted_out"))).length;
  const section = (title: string, list: Group[]) =>
    list.length > 0 && (
      <div>
        <h3 className="px-3 pb-1 pt-3 text-xs font-bold text-fg-muted">{title}</h3>
        <ul>
          {list.map((g) => (
            <li key={g.id}>
              <button type="button" aria-pressed={value === g.id} className={item(value === g.id)} onClick={() => onGroup(value === g.id ? "" : g.id)}>
                <GroupDot colour={g.colour} className={g.kind === "dynamic" ? "ring-1 ring-fg-muted ring-offset-1 ring-offset-surface" : undefined} />
                <span className="min-w-0 flex-1 truncate">{g.display_name}</span>
                <span className="text-xs tabular-nums text-fg-muted">{contacts.filter((c) => isMember(c, g, orgs)).length}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    );
  return (
    <nav aria-label={t("filterByGroup")} className="hidden min-w-0 self-start rounded-xl border border-line bg-surface p-2 shadow-card lg:sticky lg:top-4 lg:block">
      <button type="button" aria-pressed={!value && !quality} className={item(!value && !quality)} onClick={() => (onGroup(""), onQuality(""))}>
        <Users aria-hidden className="size-4 text-fg-muted" />
        <span className="flex-1">{t("allContacts")}</span>
        <span className="text-xs tabular-nums text-fg-muted">{contacts.length}</span>
      </button>
      {section(t("groupsStatic"), groups.filter((g) => g.kind === "static"))}
      {section(t("groupsDynamic"), groups.filter((g) => g.kind === "dynamic"))}
      <div>
        <h3 className="px-3 pb-1 pt-3 text-xs font-bold text-fg-muted">{t("needsCare")}</h3>
        <ul>
          {QUALITY.map((k) => (
            <li key={k}>
              <button type="button" aria-pressed={quality === k} className={item(quality === k)} onClick={() => onQuality(quality === k ? "" : k)}>
                <span className="min-w-0 flex-1 truncate">{t(`q_${k}`)}</span>
                <span className="text-xs tabular-nums text-warn">{qualityCount(k)}</span>
              </button>
            </li>
          ))}
          {duplicates > 0 && (
            <li>
              <Link to="/broadcast/contacts/duplicates" className={item(false)}>
                <span className="min-w-0 flex-1 truncate">{t("dqDuplicates")}</span>
                <span className="text-xs tabular-nums text-warn">{duplicates}</span>
                <ChevronRight aria-hidden className="size-3.5 text-fg-muted" />
              </Link>
            </li>
          )}
        </ul>
      </div>
      <div className="border-t border-line p-2 pt-3">
        <Link to="/broadcast/groups" className="text-xs text-link hover:underline">
          {t("manageGroups")}
        </Link>
      </div>
    </nav>
  );
}

function ContactList(props: {
  contacts: Contact[];
  total: number;
  groups: Group[];
  q: string;
  onQ: (v: string) => void;
  channel: ChannelKind | "";
  onChannel: (v: string) => void;
  sort: Sort;
  onSort: (v: Sort) => void;
  group: string;
  quality: Quality | "";
  onQuality: (q: string) => void;
  duplicates: number;
  onGroup: (g: string) => void;
  filtered: boolean;
  onClear: () => void;
}) {
  const t = useBT();
  const perms = usePerms();
  const notify = useNotify();
  const [selected, setSelected] = useState<string[]>([]);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const batch = useBatchGroups();
  const del = useBatchDelete();
  const { rows, pager } = usePaged(props.contacts, `${props.q}|${props.group}|${props.quality}|${props.channel}|${props.sort}`);
  const groupById = new Map(props.groups.map((g) => [g.id, g]));
  const staticGroups = props.groups.filter((g) => g.kind === "static");
  const canEdit = perms.can("broadcast.contacts.update");
  const canDelete = perms.can("broadcast.contacts.delete");
  const selectable = canEdit || canDelete;
  const visibleIds = rows.map((c) => c.id);
  const allOnPage = visibleIds.length > 0 && visibleIds.every((id) => selected.includes(id));
  const selectedInList = selected.filter((id) => props.contacts.some((c) => c.id === id));

  const applyGroup = (id: string, add: boolean) =>
    batch.mutate(
      { ids: selectedInList, add_groups: add ? [id] : [], remove_groups: add ? [] : [id] },
      { onSuccess: (r) => notify({ type: "success", header: t(add ? "bulkAdded" : "bulkRemoved", { count: r.updated, group: groupById.get(id)?.display_name ?? id }) }), onError: (e) => notify({ type: "error", header: errorSummary(e) }) },
    );

  return (
    <section aria-label={t("contactsTitle")} className="min-w-0 rounded-xl border border-line bg-surface shadow-card">
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3">
        <div className="relative min-w-48 flex-1">
          <Search aria-hidden className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-fg-subtle" />
          <input type="search" aria-label={t("searchContacts")} placeholder={t("searchContactsPlaceholder")} value={props.q} onChange={(e) => props.onQ(e.target.value)} className={clsx(inputClass, "ps-9")} />
        </div>
        {/* The panel beside the list, as two fields where there is no room for it. */}
        <div className="flex flex-wrap items-center gap-2 lg:hidden">
          <Select width="auto" aria-label={t("filterByGroup")} value={props.group} onChange={(e) => props.onGroup(e.target.value)} options={[{ value: "", label: t("allContacts") }, ...props.groups.map((g) => ({ value: g.id, label: g.display_name }))]} />
          <Select width="auto" aria-label={t("needsCare")} value={props.quality} onChange={(e) => props.onQuality(e.target.value)} options={[{ value: "", label: t("anyQuality") }, ...QUALITY.map((k) => ({ value: k, label: t(`q_${k}`) }))]} />
          {props.duplicates > 0 && (
            <Link to="/broadcast/contacts/duplicates" className="text-sm text-link hover:underline">
              {t("dqDuplicates")} ({props.duplicates})
            </Link>
          )}
        </div>
        <Select
          width="auto"
          aria-label={t("filterChannel")}
          value={props.channel}
          onChange={(e) => props.onChannel(e.target.value)}
          options={[{ value: "", label: t("anyChannel") }, ...CHANNEL_KINDS.map((k) => ({ value: k, label: t("hasChannel", { channel: t(`ch_${k}`) }) }))]}
        />
        <Select
          width="auto"
          aria-label={t("sortBy")}
          value={props.sort}
          onChange={(e) => props.onSort(e.target.value as Sort)}
          options={[
            { value: "name", label: t("sortName") },
            { value: "organisation", label: t("sortOrganisation") },
            { value: "updated", label: t("sortUpdated") },
          ]}
        />
        <span aria-live="polite" className="text-sm tabular-nums text-fg-muted">
          {t("pageOf", { shown: props.contacts.length, total: props.total })}
        </span>
        {props.filtered && (
          <Button size="sm" variant="ghost" onClick={props.onClear}>
            <X aria-hidden className="size-4" />
            {t("clearFilters")}
          </Button>
        )}
      </div>

      {selectedInList.length > 0 && (
        <div role="region" aria-label={t("bulkActions")} className="flex flex-wrap items-center gap-2 border-b border-line bg-accent-soft px-4 py-2 text-sm">
          <span className="font-semibold text-fg">{t("selectedCount", { count: selectedInList.length })}</span>
          {canEdit && (
            <>
              <Select
                width="auto"
                aria-label={t("addToGroup")}
                value=""
                onChange={(e) => e.target.value && applyGroup(e.target.value, true)}
                options={[{ value: "", label: t("addToGroup") }, ...staticGroups.map((g) => ({ value: g.id, label: g.display_name }))]}
              />
              <Select
                width="auto"
                aria-label={t("removeFromGroup")}
                value=""
                onChange={(e) => e.target.value && applyGroup(e.target.value, false)}
                options={[{ value: "", label: t("removeFromGroup") }, ...staticGroups.map((g) => ({ value: g.id, label: g.display_name }))]}
              />
            </>
          )}
          {canDelete && (
            <Button size="sm" variant="danger" onClick={() => setConfirmDelete(true)}>
              <Trash2 aria-hidden className="size-4" />
              {t("delete")}
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={() => setSelected([])}>
            {t("clearSelection")}
          </Button>
        </div>
      )}

      {props.contacts.length === 0 ? (
        props.filtered ? (
          <EmptyState icon={Search} title={t("noMatchingContacts")} description={t("noMatchingContactsBody")} action={<Button onClick={props.onClear}>{t("clearFilters")}</Button>} />
        ) : (
          <EmptyState icon={Users} title={t("noContacts")} description={t("noContactsBody")} />
        )
      ) : (
        <div className="overflow-x-auto">
          <table aria-label={t("contactsTitle")} className="w-full border-collapse text-sm">
            <thead>
              <tr className="text-start text-xs font-semibold text-fg-muted">
                {selectable && (
                  <th scope="col" className="w-10 border-b border-line px-4 py-1.5">
                    <input
                      type="checkbox"
                      aria-label={t("selectPage")}
                      checked={allOnPage}
                      onChange={() => setSelected(allOnPage ? selected.filter((id) => !visibleIds.includes(id)) : [...new Set([...selected, ...visibleIds])])}
                      className="size-4 accent-accent"
                    />
                  </th>
                )}
                <th scope="col" className="border-b border-line px-4 py-1.5 text-start">
                  {t("colContact")}
                </th>
                <th scope="col" className="border-b border-line px-4 py-1.5 text-start max-md:hidden">
                  {t("colOrganisation")}
                </th>
                <th scope="col" className="border-b border-line px-4 py-1.5 text-start max-xl:hidden">
                  {t("colGroups")}
                </th>
                <th scope="col" className="border-b border-line px-4 py-1.5 text-start">
                  {t("colChannels")}
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((c) => {
                const on = selected.includes(c.id);
                return (
                  <tr key={c.id} className={on ? "bg-accent-soft/60" : "hover:bg-surface-2/60"}>
                    {selectable && (
                      <td className="border-b border-line px-4 py-1.5">
                        <input type="checkbox" aria-label={t("selectContact", { name: c.display_name })} checked={on} onChange={() => setSelected(on ? selected.filter((x) => x !== c.id) : [...selected, c.id])} className="size-4 accent-accent" />
                      </td>
                    )}
                    <th scope="row" className="border-b border-line px-4 py-1.5 text-start font-normal">
                      <div className="flex min-w-0 items-center gap-3">
                        <Avatar name={c.display_name} size="sm" />
                        <div className="min-w-0">
                          <Link to={`/broadcast/contacts/${c.id}`} className="block truncate font-medium text-link hover:underline">
                            {c.display_name}
                          </Link>
                          <div className="truncate text-xs text-fg-muted">{[c.role, c.region].filter(Boolean).join(" · ")}</div>
                        </div>
                      </div>
                    </th>
                    <td className="max-w-56 border-b border-line px-4 py-1.5 max-md:hidden">
                      {c.organisation_id ? (
                        <Link to={`/broadcast/organisations/${c.organisation_id}`} className="line-clamp-2 text-fg hover:underline">
                          {c.organisation_name}
                        </Link>
                      ) : (
                        <span className="text-fg-muted">{t("noOrganisation")}</span>
                      )}
                    </td>
                    <td className="border-b border-line px-4 py-1.5 max-xl:hidden">
                      <div className="flex max-w-72 flex-wrap gap-1">
                        {c.groups.slice(0, 3).map((g) => {
                          const grp = groupById.get(g);
                          return grp ? (
                            <button key={g} type="button" onClick={() => props.onGroup(g)} className="max-w-full rounded-full">
                              <GroupChip name={grp.display_name} colour={grp.colour} />
                            </button>
                          ) : null;
                        })}
                        {c.groups.length > 3 && <span className="text-xs text-fg-muted">{t("more", { count: c.groups.length - 3 })}</span>}
                      </div>
                    </td>
                    <td className="border-b border-line px-4 py-1.5">
                      <ReachIcons contact={c} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {props.contacts.length > 0 && <Pager {...pager} noun={t("contactsNoun")} />}
      <ConfirmDialog
        open={confirmDelete}
        title={t("deleteContactsTitle", { count: selectedInList.length })}
        description={t("deleteContactsBody")}
        confirmLabel={t("delete")}
        busy={del.isPending}
        error={del.error}
        onCancel={() => setConfirmDelete(false)}
        onConfirm={() =>
          del.mutate(selectedInList, {
            onSuccess: (r) => {
              notify({ type: "success", header: t("contactsDeleted", { count: r.deleted }) });
              setSelected([]);
              setConfirmDelete(false);
            },
          })
        }
      />
    </section>
  );
}
