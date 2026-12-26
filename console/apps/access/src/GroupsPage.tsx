import { useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { CalendarClock, Plus, Trash2, Users } from "lucide-react";
import { dayEnd, formatDateTime, formatNumber, inputZone, useDisplayZone, useT } from "@openkaldera/app-sdk";
import {
  ApiError,
  Avatar,
  useCreateGroup,
  useDeleteGroup,
  useIamGroup,
  useIamGroups,
  useIamUsers,
  usePermissions,
  usePlatformPermissions,
  resourceName,
  useSetGroupMembers,
  useUpdateGroup,
  type Group,
  type GroupMember,
} from "@openkaldera/sdk";
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  Container,
  Dialog,
  EmptyState,
  ErrorState,
  Field,
  IconButton,
  Input,
  Loading,
  PageHeader,
  shortDuration,
  Table,
  Td,
  Textarea,
  Th,
} from "@openkaldera/ui";
import { WhoHasAccess } from "@openkaldera/registry";
import { PrincipalBindings } from "./bindings";
import { accessMessages } from "./messages";
import { dateValue, expiringMembers, groupIdFrom } from "./model";
import { Requires, type T } from "./shared";

export function GroupsPage() {
  const t = useT(accessMessages);
  const [creating, setCreating] = useState(false);
  const perms = usePlatformPermissions(["iam.groups.create"]);
  return (
    <>
      <PageHeader
        title={t("groupsTitle")}
        description={t("groupsDescription")}
        actions={
          <Button variant="primary" onClick={() => setCreating(true)} disabledReason={perms.reason("iam.groups.create")}>
            <Plus aria-hidden className="size-4" />
            {t("newGroup")}
          </Button>
        }
      />
      <Requires permission="iam.groups.list">
        <GroupCards onCreate={() => setCreating(true)} />
        <CreateGroupDialog open={creating} onClose={() => setCreating(false)} />
      </Requires>
    </>
  );
}

function GroupCards({ onCreate }: { onCreate: () => void }) {
  const t = useT(accessMessages);
  const groups = useIamGroups();
  if (groups.isPending) return <Loading label={t("loadingGroups")} />;
  if (groups.isError) return <ErrorState error={groups.error} onRetry={() => groups.refetch()} />;
  if (groups.data.length === 0)
    return (
      <Card>
        <EmptyState icon={Users} title={t("noGroups")} description={t("noGroupsBody")} action={<Button onClick={onCreate}>{t("newGroup")}</Button>} />
      </Card>
    );
  const now = Date.now();
  return (
    <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
      {[...groups.data]
        .sort((a, b) => (a.display_name || a.id).localeCompare(b.display_name || b.id))
        .map((g) => {
          const soon = expiringMembers(g, now);
          return (
            <li key={g.id}>
              <Link to={`/access/groups/${encodeURIComponent(g.id)}`} className="block h-full rounded-xl hover:ring-2 hover:ring-accent/30 focus-visible:outline-2 focus-visible:outline-accent">
                <Card className="flex h-full flex-col gap-3 p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <h2 className="type-subheading truncate text-fg">{g.display_name || g.id}</h2>
                      {g.description && <p className="mt-0.5 line-clamp-2 text-xs text-fg-muted">{g.description}</p>}
                    </div>
                    <div className="text-end">
                      <div className="type-figure text-2xl leading-7 text-fg">{formatNumber(g.members.length)}</div>
                      <div className="text-xs text-fg-muted">{t("groupMembers", { count: g.members.length })}</div>
                    </div>
                  </div>
                  <div aria-hidden className="flex -space-x-1.5">
                    {g.members.slice(0, 8).map((m) => (
                      <span key={m.user} className="rounded-full ring-2 ring-surface">
                        <Avatar email={m.user} size={22} />
                      </span>
                    ))}
                  </div>
                  {soon > 0 && (
                    <div className="mt-auto">
                      <Badge tone="warn">
                        <CalendarClock aria-hidden className="size-3.5" />
                        {t("expiringMarker", { count: soon })}
                      </Badge>
                    </div>
                  )}
                </Card>
              </Link>
            </li>
          );
        })}
    </ul>
  );
}

function CreateGroupDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useT(accessMessages);
  const create = useCreateGroup();
  const navigate = useNavigate();
  const [name, setName] = useState("");
  const [id, setId] = useState<string | null>(null);
  const [description, setDescription] = useState("");
  const [error, setError] = useState<string | null>(null);
  const groupId = id ?? groupIdFrom(name);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    create.mutate(
      { id: groupId, display_name: name.trim(), description: description.trim() },
      {
        onSuccess: (g) => {
          onClose();
          navigate(`/access/groups/${encodeURIComponent(g.id)}`);
        },
        onError: (err) => setError(err instanceof ApiError ? err.message : t("createGroupFailed")),
      },
    );
  };
  return (
    <Dialog open={open} onClose={onClose} title={t("createGroupTitle")} description={t("createGroupDescription")}>
      <form onSubmit={submit} className="flex flex-col gap-4">
        <Field label={t("groupName")}>
          <Input value={name} onChange={(e) => setName(e.target.value)} required />
        </Field>
        <Field label={t("groupId")} hint={t("groupIdHint")}>
          <Input value={groupId} onChange={(e) => setId(e.target.value.toLowerCase())} pattern="[a-z0-9][a-z0-9-]{1,40}" required />
        </Field>
        <Field label={t("groupDescription")}>
          <Textarea value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        {error && <p role="alert" className="text-sm text-bad">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            {t("cancel")}
          </Button>
          <Button type="submit" variant="primary" loading={create.isPending}>
            {t("createGroup")}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

export function GroupPage() {
  const { id = "" } = useParams();
  return <GroupDetail id={id} />;
}

function GroupDetail({ id }: { id: string }) {
  const t = useT(accessMessages);
  const name = resourceName("group", id);
  const perms = usePermissions(name, ["iam.groups.get", "iam.groups.update", "iam.groups.delete"]);
  const group = useIamGroup(id, perms.can("iam.groups.get"));
  const remove = useDeleteGroup();
  const navigate = useNavigate();
  const [confirm, setConfirm] = useState(false);
  if (perms.pending) return <Loading label={t("checkingPermission")} />;
  if (!perms.can("iam.groups.get")) return <EmptyState headingLevel={1} title={t("notPermitted")} description={perms.reason("iam.groups.get") ?? ""} />;
  if (group.isPending) return <Loading label={t("loadingGroups")} />;
  if (group.isError) {
    if (group.error instanceof ApiError && group.error.status === 404)
      return (
        <EmptyState
          headingLevel={1}
          title={t("groupNotFound")}
          description={t("groupNotFoundBody", { id })}
          action={
            <Link to="/access/groups" className="text-sm font-medium text-link hover:underline">
              {t("backToGroups")}
            </Link>
          }
        />
      );
    return <ErrorState error={group.error} onRetry={() => group.refetch()} />;
  }
  const g = group.data;
  return (
    <>
      <PageHeader
        title={g.display_name || g.id}
        description={g.description || undefined}
        actions={
          <Button variant="danger" onClick={() => setConfirm(true)} disabledReason={perms.reason("iam.groups.delete")}>
            <Trash2 aria-hidden className="size-4" />
            {t("deleteGroup")}
          </Button>
        }
      />
      <div className="grid gap-6 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <Members key={`m-${g.id}`} group={g} canEdit={perms.can("iam.groups.update")} reason={perms.reason("iam.groups.update")} />
        <Details key={`d-${g.id}`} group={g} reason={perms.reason("iam.groups.update")} />
      </div>
      <div className="mt-6">
        <PrincipalBindings principal={`group:${g.id}`} title={t("groupBindingsTitle")} description={t("groupBindingsDescription")} />
      </div>
      <div className="mt-6">
        <WhoHasAccess resource={name} label={g.display_name || g.id} />
      </div>
      <ConfirmDialog
        open={confirm}
        title={t("deleteGroupTitle", { name: g.display_name || g.id })}
        description={t("deleteGroupBody")}
        confirmLabel={t("deleteGroup")}
        busy={remove.isPending}
        error={remove.error}
        onCancel={() => setConfirm(false)}
        onConfirm={() => remove.mutate(g.id, { onSuccess: () => navigate("/access/groups") })}
      />
    </>
  );
}

function Details({ group, reason }: { group: Group; reason: string | undefined }) {
  const t = useT(accessMessages);
  const update = useUpdateGroup(group.id);
  const [name, setName] = useState(group.display_name);
  const [description, setDescription] = useState(group.description);
  const save = (e: FormEvent) => {
    e.preventDefault();
    update.mutate({ display_name: name.trim(), description: description.trim() });
  };
  return (
    <Container title={t("groupDetails")} description={t("groupDetailsDescription", { id: group.id })}>
      <form onSubmit={save} className="flex flex-col gap-4">
        <Field label={t("groupName")}>
          <Input value={name} onChange={(e) => setName(e.target.value)} required />
        </Field>
        <Field label={t("groupDescription")}>
          <Textarea value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        <SaveRow t={t} pending={update.isPending} done={update.isSuccess} error={update.error} label={t("saveGroup")} reason={reason} />
      </form>
    </Container>
  );
}

function SaveRow({ t, pending, done, error, label, reason }: { t: T; pending: boolean; done: boolean; error: unknown; label: string; reason?: string }) {
  return (
    <div className="flex flex-wrap items-center justify-end gap-3 border-t border-line pt-4">
      <span role="status" className={`text-sm ${error ? "text-bad" : "text-fg-muted"}`}>
        {error ? t("saveFailed", { reason: error instanceof Error ? error.message : "" }) : done ? t("saved") : ""}
      </span>
      <Button type="submit" loading={pending} disabledReason={reason}>
        {label}
      </Button>
    </div>
  );
}

function ends(t: T, iso: string | null, now: number) {
  if (!iso) return { text: t("endsNever"), soon: false };
  const left = (Date.parse(iso) - now) / 1000;
  return left > 0 ? { text: t("endsIn", { time: shortDuration(left) }), soon: left <= 7 * 86400 } : { text: t("endedAgo", { time: shortDuration(-left) }), soon: true };
}

function Members({ group, canEdit, reason }: { group: Group; canEdit: boolean; reason: string | undefined }) {
  const t = useT(accessMessages);
  const platform = usePlatformPermissions(["iam.users.list"]);
  const users = useIamUsers(canEdit && platform.can("iam.users.list"));
  const setMembers = useSetGroupMembers(group.id);
  const [members, setList] = useState<GroupMember[]>(group.members);
  const [who, setWho] = useState("");
  const zone = inputZone(useDisplayZone());
  const [until, setUntil] = useState("");
  const now = Date.now();
  const candidates = (users.data ?? []).filter((u) => !members.some((m) => m.user === u.email));
  const add = () => {
    const user = who.trim();
    if (!user || members.some((m) => m.user === user)) return;
    setList([...members, { user, expires_at: dayEnd(until) }]);
    setWho("");
    setUntil("");
  };
  const save = (e: FormEvent) => {
    e.preventDefault();
    setMembers.mutate(members);
  };
  return (
    <Container title={t("membersTitle")} description={t("membersDescription")} flush>
      <form onSubmit={save}>
        {members.length === 0 ? (
          <p className="p-5 text-sm text-fg-muted">{t("noMembers")}</p>
        ) : (
          <Table label={t("membersTitle")}>
            <thead>
              <tr>
                <Th>{t("colMember")}</Th>
                <Th>{zone.label(t("colEnds"))}</Th>
                <Th>
                  <span className="sr-only">{t("colActions")}</span>
                </Th>
              </tr>
            </thead>
            <tbody>
              {members.map((m) => {
                const e = ends(t, m.expires_at, now);
                return (
                  <tr key={m.user}>
                    <Td>
                      <Link to={`/access/users/${encodeURIComponent(m.user)}`} className="font-medium text-link hover:underline">
                        {m.user}
                      </Link>
                    </Td>
                    <Td>
                      <div className="flex flex-wrap items-center gap-2">
                        <Input
                          type="date"
                          aria-label={t("memberEndsLabel", { user: m.user })}
                          className="w-40"
                          value={dateValue(m.expires_at)}
                          onChange={(ev) => setList(members.map((x) => (x.user === m.user ? { ...x, expires_at: dayEnd(ev.target.value) } : x)))}
                        />
                        <span className={`text-xs ${e.soon ? "font-medium text-warn" : "text-fg-muted"}`} title={m.expires_at ? formatDateTime(m.expires_at) : undefined}>
                          {e.text}
                        </span>
                      </div>
                    </Td>
                    <Td align="right">
                      <IconButton variant="ghost" icon={Trash2} label={t("removeMember", { user: m.user })} onClick={() => setList(members.filter((x) => x.user !== m.user))} />
                    </Td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        )}
        <div className="flex flex-wrap items-end gap-3 border-t border-line p-4">
          <h3 className="sr-only">{t("addMember")}</h3>
          <div className="min-w-56 flex-1">
            <Field label={t("memberEmail")}>
              <Input type="email" list="group-member-candidates" value={who} onChange={(e) => setWho(e.target.value)} />
            </Field>
            <datalist id="group-member-candidates">
              {candidates.map((u) => (
                <option key={u.email} value={u.email}>
                  {u.display_name}
                </option>
              ))}
            </datalist>
          </div>
          <Field label={zone.label(t("memberEnds"))}>
            <Input type="date" className="w-40" value={until} onChange={(e) => setUntil(e.target.value)} />
          </Field>
          <Button type="button" onClick={add} disabled={!who.trim()}>
            <Plus aria-hidden className="size-4" />
            {t("addMemberButton")}
          </Button>
        </div>
        <div className="px-4 pb-4">
          <SaveRow t={t} pending={setMembers.isPending} done={setMembers.isSuccess} error={setMembers.error} label={t("saveMembers")} reason={reason} />
        </div>
      </form>
    </Container>
  );
}
