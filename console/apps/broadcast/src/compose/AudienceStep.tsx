import { useMemo, useState } from "react";
import { clsx } from "clsx";
import { Search, Undo2, UserMinus, X } from "lucide-react";
import { Container, ErrorState, IconButton, inputClass, Loading } from "@openkaldera/ui";
import { useContacts, useGroups, useOrganisations } from "../api/hooks";
import type { Audience, BroadcastInput } from "../api/schemas";
import { resolveAudience } from "../model/audience";
import { Avatar, GroupDot } from "../shared/ui";
import { fmt, useBT } from "../text";

export function AudienceStep({ draft, onChange }: { draft: BroadcastInput; onChange: (d: BroadcastInput) => void }) {
  const t = useBT();
  const groups = useGroups();
  const orgs = useOrganisations();
  const contacts = useContacts();
  const [orgQ, setOrgQ] = useState("");
  const [personQ, setPersonQ] = useState("");
  const [listQ, setListQ] = useState("");
  const a = draft.audience;
  const set = (next: Partial<Audience>) => onChange({ ...draft, audience: { ...a, ...next } });
  const toggle = (k: keyof Audience, id: string) => set({ [k]: a[k].includes(id) ? a[k].filter((x) => x !== id) : [...a[k], id] });
  const failed = [groups, orgs, contacts].find((q) => q.isError);
  const resolved = useMemo(
    () => (contacts.data && groups.data && orgs.data ? resolveAudience({ ...a, exclude: [] }, contacts.data, groups.data, orgs.data) : []),
    [a, contacts.data, groups.data, orgs.data],
  );
  if (failed) return <ErrorState error={failed.error} onRetry={() => failed.refetch()} />;
  if (!groups.data || !orgs.data || !contacts.data) return <Loading />;
  const byId = new Map(contacts.data.map((c) => [c.id, c]));
  const people = personQ.trim()
    ? contacts.data.filter((c) => !a.contacts.includes(c.id) && `${c.display_name} ${c.organisation_name}`.toLowerCase().includes(personQ.trim().toLowerCase())).slice(0, 8)
    : [];
  const shown = resolved.filter((c) => !listQ.trim() || `${c.display_name} ${c.organisation_name}`.toLowerCase().includes(listQ.trim().toLowerCase()));
  const chip = (on: boolean) => clsx("flex w-full items-center gap-2 rounded-lg border px-3 py-2 text-start text-sm", on ? "border-accent bg-accent-soft font-medium text-fg" : "border-line text-fg hover:bg-surface-2");
  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <div className="flex min-w-0 flex-col gap-6">
        <Container title={t("audGroups")} description={t("audGroupsHint")}>
          {(["static", "dynamic"] as const).map((kind) => (
            <div key={kind} className="mb-4 last:mb-0">
              <h3 className="mb-2 text-xs font-bold text-fg-muted">{t(kind === "static" ? "groupsStatic" : "groupsDynamic")}</h3>
              <ul className="grid gap-2 sm:grid-cols-2">
                {groups.data
                  .filter((g) => g.kind === kind)
                  .map((g) => {
                    const on = a.groups.includes(g.id);
                    return (
                      <li key={g.id}>
                        <button type="button" aria-pressed={on} onClick={() => toggle("groups", g.id)} className={chip(on)}>
                          <GroupDot colour={g.colour} />
                          <span className="min-w-0 flex-1 truncate">{g.display_name}</span>
                          <span className="text-xs tabular-nums text-fg-muted">{fmt.num(g.member_count)}</span>
                        </button>
                      </li>
                    );
                  })}
              </ul>
            </div>
          ))}
        </Container>
        <Container title={t("audOrgs")} description={t("audOrgsHint")}>
          <div className="relative mb-3">
            <Search aria-hidden className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-fg-subtle" />
            <input type="search" aria-label={t("searchOrgs")} placeholder={t("searchOrgs")} value={orgQ} onChange={(e) => setOrgQ(e.target.value)} className={clsx(inputClass, "ps-9")} />
          </div>
          <ul className="grid max-h-64 gap-2 overflow-y-auto sm:grid-cols-2">
            {orgs.data
              .filter((o) => !orgQ.trim() || o.display_name.toLowerCase().includes(orgQ.trim().toLowerCase()))
              .sort((x, y) => x.display_name.localeCompare(y.display_name))
              .map((o) => {
                const on = a.organisations.includes(o.id);
                return (
                  <li key={o.id}>
                    <button type="button" aria-pressed={on} onClick={() => toggle("organisations", o.id)} className={chip(on)}>
                      <span className="min-w-0 flex-1 truncate">{o.display_name}</span>
                      <span className="text-xs tabular-nums text-fg-muted">{fmt.num(o.contact_count)}</span>
                    </button>
                  </li>
                );
              })}
          </ul>
        </Container>
        <Container title={t("audPeople")} description={t("audPeopleHint")}>
          <div className="relative">
            <Search aria-hidden className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-fg-subtle" />
            <input type="search" aria-label={t("audAddPerson")} placeholder={t("audAddPerson")} value={personQ} onChange={(e) => setPersonQ(e.target.value)} className={clsx(inputClass, "ps-9")} />
          </div>
          {people.length > 0 && (
            <ul className="mt-2 rounded-lg border border-line">
              {people.map((c) => (
                <li key={c.id} className="border-b border-line last:border-b-0">
                  <button type="button" onClick={() => (set({ contacts: [...a.contacts, c.id] }), setPersonQ(""))} className="flex w-full items-center gap-2 px-3 py-2 text-start text-sm hover:bg-surface-2">
                    <Avatar name={c.display_name} size="sm" />
                    <span className="min-w-0 flex-1 truncate">{c.display_name}</span>
                    <span className="truncate text-xs text-fg-muted">{c.organisation_name}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {a.contacts.length > 0 && (
            <ul className="mt-3 flex flex-wrap gap-2">
              {a.contacts.map((id) => (
                <li key={id} className="inline-flex items-center gap-1 rounded-full border border-line bg-surface-2 py-0.5 ps-2.5 pe-1 text-sm">
                  {byId.get(id)?.display_name ?? id}
                  <IconButton label={t("removeName", { name: byId.get(id)?.display_name ?? id })} icon={X} className="size-6" onClick={() => toggle("contacts", id)} />
                </li>
              ))}
            </ul>
          )}
        </Container>
      </div>
      <Container title={t("audWho", { count: resolved.length - a.exclude.filter((x) => resolved.some((c) => c.id === x)).length })} description={t("audWhoHint")} flush className="xl:sticky xl:top-4 xl:self-start">
        <div className="border-b border-line px-4 py-3">
          <input type="search" aria-label={t("searchContacts")} placeholder={t("searchContacts")} value={listQ} onChange={(e) => setListQ(e.target.value)} className={inputClass} />
        </div>
        {resolved.length === 0 ? (
          <p className="px-5 py-10 text-center text-sm text-fg-muted">{t("audEmpty")}</p>
        ) : (
          <ul className="max-h-[32rem] divide-y divide-line overflow-y-auto">
            {shown.map((c) => {
              const out = a.exclude.includes(c.id);
              return (
                <li key={c.id} className={clsx("flex items-center gap-3 px-4 py-2", out && "opacity-60")}>
                  <Avatar name={c.display_name} size="sm" />
                  <div className="min-w-0 flex-1">
                    <div className={clsx("truncate text-sm text-fg", out && "line-through")}>{c.display_name}</div>
                    <div className="truncate text-xs text-fg-muted">{c.organisation_name}</div>
                  </div>
                  <IconButton label={out ? t("includeName", { name: c.display_name }) : t("excludeName", { name: c.display_name })} icon={out ? Undo2 : UserMinus} onClick={() => toggle("exclude", c.id)} />
                </li>
              );
            })}
          </ul>
        )}
      </Container>
    </div>
  );
}
