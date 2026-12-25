import { useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { clsx } from "clsx";
import { Megaphone, Pencil, Search, Trash2, UserMinus, UserPlus, Users } from "lucide-react";
import { formatNumber, useNotify } from "@openkaldera/app-sdk";
import { Badge, Button, buttonClass, Checkbox, ConfirmDialog, Container, Dialog, EmptyState, ErrorState, IconButton, inputClass, Loading, PageHeader, Pager, usePaged } from "@openkaldera/ui";
import { useBatchGroups, useContacts, useDeleteGroup, useGroups, useOrganisations } from "../api/hooks";
import type { Contact, Group } from "../api/schemas";
import { ReachIcons, ReachStrip } from "../contacts/consent";
import { membersOf } from "../model/audience";
import { usePerms } from "../shared/perms";
import { Avatar, GroupDot } from "../shared/ui";
import { useBT } from "../text";
import { GroupForm } from "./GroupForm";
import { useRuleText } from "./ruleText";

export function GroupPage() {
  const t = useBT();
  const { id = "" } = useParams();
  const perms = usePerms();
  const groups = useGroups();
  const contacts = useContacts();
  const orgs = useOrganisations();
  const del = useDeleteGroup();
  const batch = useBatchGroups();
  const notify = useNotify();
  const navigate = useNavigate();
  const ruleText = useRuleText(orgs.data ?? []);
  const [editing, setEditing] = useState(false);
  const [adding, setAdding] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const failed = [groups, contacts, orgs].find((x) => x.isError);
  const g = groups.data?.find((x) => x.id === id);
  const members = useMemo(() => (g && contacts.data && orgs.data ? membersOf(g, contacts.data, orgs.data).sort((a, b) => a.display_name.localeCompare(b.display_name)) : []), [g, contacts.data, orgs.data]);
  const { rows, pager } = usePaged(members, id);
  if (failed)
    return (
      <>
        <PageHeader title={t("groupsTitle")} />
        <ErrorState error={failed.error} onRetry={() => failed.refetch()} />
      </>
    );
  if (!groups.data || !contacts.data || !orgs.data) return <Loading />;
  if (!g)
    return (
      <>
        <PageHeader title={t("groupNotFound")} />
        <EmptyState title={t("groupNotFound")} description={t("groupNotFoundBody")} headingLevel={2} />
      </>
    );
  const canEdit = perms.can("broadcast.contacts.update");
  const remove = (c: Contact) =>
    batch.mutate({ ids: [c.id], add_groups: [], remove_groups: [g.id] }, { onSuccess: () => notify({ type: "success", header: t("removedFromGroup", { name: c.display_name, group: g.display_name }) }) });
  return (
    <>
      <PageHeader
        title={g.display_name}
        description={g.description || undefined}
        actions={
          <>
            {perms.can("broadcast.messages.create") && members.length > 0 && (
              <Link to={`/broadcast/compose?group=${g.id}`} className={buttonClass("secondary")}>
                <Megaphone aria-hidden className="size-4" />
                {t("messageGroup")}
              </Link>
            )}
            {canEdit && g.kind === "static" && (
              <Button onClick={() => setAdding(true)}>
                <UserPlus aria-hidden className="size-4" />
                {t("addMembers")}
              </Button>
            )}
            {canEdit && (
              <Button onClick={() => setEditing(true)}>
                <Pencil aria-hidden className="size-4" />
                {t("edit")}
              </Button>
            )}
            {perms.can("broadcast.contacts.delete") && (
              <Button variant="danger" onClick={() => setDeleting(true)}>
                <Trash2 aria-hidden className="size-4" />
                {t("delete")}
              </Button>
            )}
          </>
        }
      />
      <div className="-mt-2 mb-5 flex flex-wrap items-center gap-3">
        <GroupDot colour={g.colour} className="size-3.5" />
        <Badge tone={g.kind === "dynamic" ? "info" : "neutral"}>{t(g.kind === "dynamic" ? "kindSegment" : "kindList")}</Badge>
        <span className="text-sm text-fg-muted">{formatNumber(members.length)} {t("membersWord", { count: members.length })}</span>
        {g.kind === "dynamic" && g.rules && <span className="text-sm text-fg">{ruleText(g.rules)}</span>}
      </div>
      <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <Container title={t("membersTitle")} description={g.kind === "dynamic" ? t("segmentMembersNote") : undefined} flush>
          {members.length === 0 ? (
            <EmptyState icon={Users} title={t("noMembers")} description={g.kind === "dynamic" ? t("noMembersSegment") : t("noMembersBody")} />
          ) : (
            <ul className="divide-y divide-line">
              {rows.map((c) => (
                <li key={c.id} className="flex flex-wrap items-center gap-3 px-5 py-2">
                  <Avatar name={c.display_name} size="sm" />
                  <div className="min-w-0 flex-1">
                    <Link to={`/broadcast/contacts/${c.id}`} className="font-medium text-link hover:underline">
                      {c.display_name}
                    </Link>
                    <div className="truncate text-xs text-fg-muted">{[c.role, c.organisation_name].filter(Boolean).join(" · ")}</div>
                  </div>
                  <ReachIcons contact={c} />
                  {canEdit && g.kind === "static" && <IconButton label={t("removeMember", { name: c.display_name })} icon={UserMinus} onClick={() => remove(c)} />}
                </li>
              ))}
            </ul>
          )}
          {members.length > 0 && <Pager {...pager} noun={t("contactsNoun")} />}
        </Container>
        {members.length > 0 && (
          <Container title={t("reachTitle")} className="max-xl:order-first">
            <ReachStrip contacts={members} />
          </Container>
        )}
      </div>
      <GroupForm open={editing} group={g} onClose={() => setEditing(false)} />
      {g.kind === "static" && <AddMembers open={adding} group={g} contacts={contacts.data} onClose={() => setAdding(false)} />}
      <ConfirmDialog
        open={deleting}
        title={t("deleteGroupTitle", { name: g.display_name })}
        description={t(g.kind === "dynamic" ? "deleteSegmentBody" : "deleteGroupBody")}
        confirmLabel={t("delete")}
        busy={del.isPending}
        error={del.error}
        onCancel={() => setDeleting(false)}
        onConfirm={() =>
          del.mutate(g.id, {
            onSuccess: () => {
              notify({ type: "success", header: t("groupDeleted", { name: g.display_name }) });
              navigate("/broadcast/groups");
            },
          })
        }
      />
    </>
  );
}

function AddMembers({ open, group, contacts, onClose }: { open: boolean; group: Group; contacts: Contact[]; onClose: () => void }) {
  const t = useBT();
  const notify = useNotify();
  const batch = useBatchGroups();
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const candidates = contacts
    .filter((c) => !c.groups.includes(group.id))
    .filter((c) => !q.trim() || `${c.display_name} ${c.organisation_name} ${c.role}`.toLowerCase().includes(q.trim().toLowerCase()))
    .sort((a, b) => a.display_name.localeCompare(b.display_name));
  const close = () => {
    setPicked([]);
    setQ("");
    onClose();
  };
  return (
    <Dialog
      open={open}
      onClose={close}
      title={t("addMembersTitle", { group: group.display_name })}
      footer={
        <>
          <Button variant="ghost" onClick={close}>
            {t("cancel")}
          </Button>
          <Button
            variant="primary"
            disabled={!picked.length}
            loading={batch.isPending}
            onClick={() =>
              batch.mutate(
                { ids: picked, add_groups: [group.id], remove_groups: [] },
                {
                  onSuccess: (r) => {
                    notify({ type: "success", header: t("bulkAdded", { count: r.updated, group: group.display_name }) });
                    close();
                  },
                },
              )
            }
          >
            {t("addCount", { count: picked.length })}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <div className="relative">
          <Search aria-hidden className="pointer-events-none absolute start-3 top-1/2 size-4 -translate-y-1/2 text-fg-subtle" />
          <input type="search" aria-label={t("searchContacts")} placeholder={t("searchContactsPlaceholder")} value={q} onChange={(e) => setQ(e.target.value)} className={clsx(inputClass, "ps-9")} />
        </div>
        <ul className="max-h-80 overflow-y-auto rounded-lg border border-line">
          {candidates.map((c) => (
            <li key={c.id} className="border-b border-line px-3 py-1.5 last:border-b-0">
              <Checkbox checked={picked.includes(c.id)} onChange={(v) => setPicked(v ? [...picked, c.id] : picked.filter((x) => x !== c.id))}>
                <span className="min-w-0">
                  <span className="block truncate">{c.display_name}</span>
                  <span className="block truncate text-xs text-fg-muted">{c.organisation_name}</span>
                </span>
              </Checkbox>
            </li>
          ))}
          {candidates.length === 0 && <li className="px-3 py-6 text-center text-sm text-fg-muted">{t("noMatchingContacts")}</li>}
        </ul>
        {batch.error && <ErrorState error={batch.error} />}
      </div>
    </Dialog>
  );
}
