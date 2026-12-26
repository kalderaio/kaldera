import { useMemo, useState, type FormEvent } from "react";
import { Link, useParams } from "react-router";
import { formatDateTime, formatNumber, useT } from "@openkaldera/app-sdk";
import { ApiError, Avatar, useApplyPreset, useAudit, useCreateIamUser, useIamGroups, useIamUsers, usePlatformPermissions, usePresets } from "@openkaldera/sdk";
import { Badge, Button, Container, EmptyState, ErrorState, Field, inputClass, Loading, PageHeader, Pager, Select, Table, Td, Th, usePaged, When } from "@openkaldera/ui";
import { PrincipalBindings } from "./bindings";
import { accessMessages } from "./messages";
import { eventsFor, groupsOf } from "./model";
import { AuditTable } from "./AuditTable";
import { ago, Requires } from "./shared";
import { AccountExpiry, UserGroups } from "./UserAccess";
import { AccountStatus, TemporaryPasswordNote, UserPassword } from "./UserAccount";
import { MfaMark, UserMfa } from "./UserMfa";
import { UserSessions } from "./UserSessions";

export function UsersPage() {
  const t = useT(accessMessages);
  return (
    <>
      <PageHeader title={t("users")} description={t("usersDescription")} />
      <Requires permission="iam.users.list">
        <UsersList />
        <div className="mt-6">
          <CreateUser />
        </div>
      </Requires>
    </>
  );
}

function UsersList() {
  const t = useT(accessMessages);
  const users = useIamUsers();
  const groups = useIamGroups();
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState("");
  const list = users.data ?? [];
  const now = Date.now();
  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return list.filter(
      (u) => (q === "" || `${u.email} ${u.display_name}`.toLowerCase().includes(q)) && (group === "" || groupsOf(u.email, groups.data ?? []).some((g) => g.id === group)),
    );
  }, [list, query, group, groups.data]);
  const paged = usePaged(rows, `${query}|${group}`);
  if (users.isPending) return <Loading label={t("loadingUsers")} />;
  if (users.isError) return <ErrorState error={users.error} onRetry={() => users.refetch()} />;
  return (
    <Container flush>
      <div className="flex flex-wrap items-end gap-4 border-b border-line p-4">
        <label className="flex min-w-0 flex-1 flex-col gap-1.5 text-sm sm:max-w-xs">
          <span className="font-medium text-fg">{t("searchUsers")}</span>
          <input type="search" className={inputClass} value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("searchUsersPlaceholder")} />
        </label>
        <label className="flex flex-col gap-1.5 text-sm">
          <span className="font-medium text-fg">{t("groupFilter")}</span>
          <Select value={group} onChange={(e) => setGroup(e.target.value)} options={[{ value: "", label: t("groupAll") }, ...(groups.data ?? []).map((g) => ({ value: g.id, label: g.display_name || g.id }))]} />
        </label>
        <p role="status" className="text-sm text-fg-muted">
          {`${formatNumber(rows.length)} / ${formatNumber(list.length)}`}
        </p>
      </div>
      {rows.length === 0 ? (
        <EmptyState title={t("noUsersMatch")} description={t("noUsersMatchBody")} />
      ) : (
        <>
          <Table label={t("users")}>
            <thead>
              <tr>
                <Th>{t("email")}</Th>
                <Th>{t("name")}</Th>
                <Th>{t("colGroups")}</Th>
                <Th>{t("colMfa")}</Th>
                <Th>{t("colAccountEnds")}</Th>
                <Th>{t("created")}</Th>
              </tr>
            </thead>
            <tbody>
              {paged.rows.map((u) => {
                const mine = groupsOf(u.email, groups.data ?? [], now);
                return (
                  <tr key={u.email}>
                    <Td>
                      <span className="flex items-center gap-2.5">
                        <Avatar email={u.email} version={u.avatar_version} size={28} />
                        <Link to={`/access/users/${encodeURIComponent(u.email)}`} className="font-medium text-link hover:underline">
                          {u.email}
                        </Link>
                        {u.disabled && <Badge tone="bad">{t("disabled")}</Badge>}
                      </span>
                    </Td>
                    <Td className="text-fg-muted">{u.display_name || "—"}</Td>
                    <Td>
                      <span className="flex flex-wrap gap-1">
                        {mine.length === 0 ? <span className="text-fg-muted">—</span> : mine.map((g) => <Badge key={g.id} tone="info">{g.display_name || g.id}</Badge>)}
                      </span>
                    </Td>
                    <Td>
                      <MfaMark on={u.mfa_enrolled} />
                    </Td>
                    <Td>{u.expires_at ? <span title={formatDateTime(u.expires_at)}>{formatDateTime(u.expires_at, { dateStyle: "medium" })}</span> : <span className="text-fg-muted">{t("endsNever")}</span>}</Td>
                    <Td>
                      <When at={u.created_at} />
                    </Td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
          <Pager {...paged.pager} noun={t("usersNoun")} />
        </>
      )}
    </Container>
  );
}

function CreateUser() {
  const t = useT(accessMessages);
  const create = useCreateIamUser();
  const apply = useApplyPreset();
  const presets = usePresets();
  const perms = usePlatformPermissions(["iam.users.create"]);
  const [email, setEmail] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [preset, setPreset] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [issued, setIssued] = useState<{ email: string; password: string; expires_at: string }[]>([]);
  const listed = presets.data?.find((p) => p.id === preset)?.bindings.some((b) => b.param);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setFormError(null);
    create.mutate(
      { email: email.trim(), display_name: displayName.trim() },
      {
        onSuccess: (r) => {
          setIssued((was) => [...was, { email: r.email, password: r.password, expires_at: r.password_expires_at }]);
          setEmail("");
          setDisplayName("");
          create.reset();
          if (preset) apply.mutate({ preset, principal: `user:${r.email}` }, { onError: (err) => setFormError(t("presetAfterCreateFailed", { reason: err.message })) });
        },
        onError: (err) => setFormError(err instanceof ApiError ? err.message : t("createUserFailed")),
      },
    );
  };
  return (
    <Container title={t("createUserTitle")} description={t("createUserDescription")}>
      <form onSubmit={submit} className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        <Field label={t("email")}>
          <input type="email" className={inputClass} value={email} onChange={(e) => setEmail(e.target.value)} required />
        </Field>
        <Field label={t("displayName")}>
          <input className={inputClass} value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
        </Field>
        <Field label={t("startingAccess")} hint={listed ? t("presetListedLater") : t("startingAccessHint")}>
          <Select value={preset} onChange={(e) => setPreset(e.target.value)} options={[{ value: "", label: t("presetNone") }, ...(presets.data ?? []).map((p) => ({ value: p.id, label: p.display_name || p.id }))]} />
        </Field>
        <div className="flex items-end justify-between gap-3 md:col-span-2 xl:col-span-3">
          <span role="alert" className="text-sm text-bad">
            {formError}
          </span>
          <Button type="submit" variant="primary" loading={create.isPending || apply.isPending} disabledReason={perms.reason("iam.users.create")}>
            {t("createUser")}
          </Button>
        </div>
      </form>
      {issued.length > 0 && (
        <div className="mt-5 flex flex-col gap-3">
          {issued.map((p) => (
            <TemporaryPasswordNote key={p.email} title={t("userCreated", { email: p.email })} issued={p} onHide={() => setIssued((was) => was.filter((x) => x !== p))} />
          ))}
        </div>
      )}
    </Container>
  );
}

export function UserPage() {
  const { id = "" } = useParams();
  return (
    <Requires permission="iam.users.list">
      <UserDetail email={id} />
    </Requires>
  );
}

function UserDetail({ email }: { email: string }) {
  const t = useT(accessMessages);
  const users = useIamUsers();
  const perms = usePlatformPermissions(["iam.audit.read"]);
  const audit = useAudit(perms.can("iam.audit.read"));
  if (users.isPending) return <Loading label={t("loadingUsers")} />;
  if (users.isError) return <ErrorState error={users.error} onRetry={() => users.refetch()} />;
  const u = users.data.find((x) => x.email === email);
  if (!u) {
    return (
      <EmptyState
        headingLevel={1}
        title={t("userNotFound")}
        description={t("userNotFoundBody", { id: email })}
        action={
          <Link to="/access/users" className="text-sm font-medium text-link hover:underline">
            {t("backToUsers")}
          </Link>
        }
      />
    );
  }
  const events = eventsFor(audit.data ?? [], u.email);
  const principal = u.principal || `user:${u.email}`;
  const tokens = events.filter((e) => e.action === "token.issue" || e.action === "token.exchange" || e.action === "token.revoke");
  return (
    <>
      <PageHeader title={u.email} description={u.display_name || undefined} actions={u.disabled ? <Badge tone="bad">{t("disabled")}</Badge> : undefined} />
      <PrincipalBindings principal={principal} title={t("userBindingsTitle")} description={t("userBindingsDescription")} />
      <div className="mt-6 grid gap-6 xl:grid-cols-3">
        <Container title={t("userDetails")}>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
            <dt className="text-fg-muted">{t("displayName")}</dt>
            <dd className="text-fg">{u.display_name || "—"}</dd>
            <dt className="text-fg-muted">{t("principal")}</dt>
            <dd className="break-all font-mono text-xs text-fg">{principal}</dd>
            <dt className="text-fg-muted">{t("created")}</dt>
            <dd className="text-fg" title={formatDateTime(u.created_at)}>
              {ago(t, u.created_at)}
            </dd>
          </dl>
        </Container>
        <UserGroups email={u.email} />
        <UserMfa user={u} />
        <AccountExpiry key={u.email} user={u} />
        <UserPassword key={`${u.email} password`} user={u} />
        <AccountStatus key={`${u.email} status`} user={u} />
      </div>
      <UserSessions key={u.email} email={u.email} />
      <div className="mt-6 grid gap-6 xl:grid-cols-2">
        <Container title={t("userTokens")} description={t("userTokensDescription")}>
          {tokens.length === 0 ? (
            <p className="text-sm text-fg-muted">{t("noUserTokens")}</p>
          ) : (
            <ul className="flex flex-col gap-2 text-sm">
              {tokens.map((e, i) => (
                <li key={`${e.at}-${i}`} className="flex flex-wrap items-baseline gap-2">
                  <Badge tone="warn">{e.action}</Badge>
                  <span className="font-mono text-xs">{e.detail || "—"}</span>
                  <span className="text-xs text-fg-muted" title={formatDateTime(e.at)}>
                    {ago(t, e.at)}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Container>
        <Container title={t("userHistory")} flush>
          {events.length === 0 ? <p className="p-5 text-sm text-fg-muted">{t("noUserHistory")}</p> : <AuditTable events={events.slice(0, 50)} />}
        </Container>
      </div>
    </>
  );
}
