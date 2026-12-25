import type { ReactNode } from "react";
import { Link, useNavigate } from "react-router";
import { CalendarClock, KeyRound, Layers, ScrollText, SearchCheck, UserRound, Users, UsersRound } from "lucide-react";
import { formatDateTime, formatNumber, useRich, useT } from "@openkaldera/app-sdk";
import { useAudit, useIamGroups, useIamUsers, useMe, usePlatformPermissions, usePrincipalBindings, useServiceTokens, useSession } from "@openkaldera/sdk";
import { ageSeconds, Badge, Button, Container, ErrorState, Loading, PageHeader, PipelineStrip, shortDuration, StatTile, StatusBadge } from "@openkaldera/ui";
import { accessMessages } from "./messages";
import { AppIconOf, useConsoleApps } from "./AppPicker";
import { PrincipalBindings } from "./bindings";
import { expiringSoon, expiryState, tokenState } from "./model";
import { code, strong } from "./shared";

export function AccessOverview() {
  const t = useT(accessMessages);
  const rich = useRich(accessMessages);
  const me = useMe();
  const bindings = usePrincipalBindings(me.data?.principal);
  const perms = usePlatformPermissions(["iam.users.list"]);
  const apps = useConsoleApps();
  const { signOut } = useSession();
  const navigate = useNavigate();
  const now = Date.now();
  if (me.isPending) return <Loading label={t("loadingYourIdentity")} />;
  if (me.isError) return <ErrorState error={me.error} onRetry={() => me.refetch()} />;
  const expiry = expiryState(me.data.expires_at, now);
  const left = me.data.expires_at ? (Date.parse(me.data.expires_at) - now) / 1000 : Infinity;
  const allApps = me.data.apps.includes("*");
  const held = bindings.data?.length ?? 0;
  const byId = new Map(apps.map((a) => [a.id, a]));
  return (
    <>
      <PageHeader title={t("access")} description={t("overviewDescription")} />
      <Container title={t("decision")} description={t("decisionDescription")}>
        <PipelineStrip
          label={t("decision")}
          stages={[
            { id: "token", label: t("stageToken"), sublabel: left > 0 ? (left === Infinity ? t("neverExpires") : t("expiresIn", { time: shortDuration(left) })) : t("stageTokenExpired"), status: expiry === "unknown" ? "ok" : expiry },
            { id: "bindings", label: t("stageBindings"), sublabel: bindings.data ? t("stageBindingsSub", { count: held }) : t("loadingBindings"), status: held > 0 ? "ok" : "unknown" },
            { id: "check", label: t("stageCheck"), sublabel: t("stageCheckSub"), status: "ok" },
          ]}
        />
        <ul className="mt-4 flex flex-col gap-2 text-sm text-fg-muted">
          <li>{rich("explainRoles", { code, strong })}</li>
          <li>{rich("explainInherit", { code, strong })}</li>
          <li>{rich("explainApps", { code, strong })}</li>
        </ul>
      </Container>

      <div className="mt-6 grid gap-6 xl:grid-cols-[2fr_3fr]">
        <Container title={t("signedInAs")}>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
            <dt className="text-fg-muted">{t("user")}</dt>
            <dd className="font-medium text-fg">{me.data.subject}</dd>
            <dt className="text-fg-muted">{t("principal")}</dt>
            <dd className="break-all font-mono text-xs text-fg">{me.data.principal || "—"}</dd>
            <dt className="text-fg-muted">{t("tokenType")}</dt>
            <dd className="text-fg">{me.data.kind === "user" ? t("personalSignIn") : me.data.kind === "exchange" ? t("appToken") : t("serviceToken")}</dd>
            <dt className="text-fg-muted">{t("expires")}</dt>
            <dd className="flex flex-wrap items-center gap-2 text-fg">
              <StatusBadge status={expiry}>{left === Infinity ? t("neverExpires") : left > 0 ? t("expiresIn", { time: shortDuration(left) }) : t("expiredAgo", { time: shortDuration(-left) })}</StatusBadge>
              {me.data.expires_at && <span className="text-xs text-fg-muted">{formatDateTime(me.data.expires_at)}</span>}
            </dd>
            {me.data.account_expires_at && (
              <>
                <dt className="text-fg-muted">{t("accountEnds")}</dt>
                <dd className="text-fg">{formatDateTime(me.data.account_expires_at, { dateStyle: "medium" })}</dd>
              </>
            )}
            <dt className="text-fg-muted">{t("yourGroups")}</dt>
            <dd className="flex flex-wrap gap-1">{me.data.groups.length ? me.data.groups.map((g) => <Badge key={g} tone="info">{g}</Badge>) : <span className="text-fg-muted">—</span>}</dd>
          </dl>
          <h3 className="mt-4 mb-2 text-xs font-medium uppercase tracking-wide text-fg-muted">{t("yourApps")}</h3>
          {allApps ? (
            <p className="text-sm text-fg">{t("everyApp")}</p>
          ) : me.data.apps.length === 0 ? (
            <p className="text-sm text-fg-muted">{t("noAppsGranted")}</p>
          ) : (
            <ul className="flex flex-wrap gap-1.5">
              {me.data.apps.map((id) => (
                <li key={id} className="inline-flex items-center gap-1.5 rounded-md bg-surface-2 px-2 py-1 text-xs text-fg">
                  <AppIconOf app={byId.get(id)} className="text-fg-muted" />
                  {byId.get(id)?.name ?? id}
                </li>
              ))}
            </ul>
          )}
          <div className="mt-4 flex justify-end border-t border-line pt-4">
            <Button
              variant="danger"
              onClick={() => {
                signOut();
                navigate("/sign-in");
              }}
            >
              {t("signOut")}
            </Button>
          </div>
        </Container>
        {perms.can("iam.users.list") ? <AdminTiles /> : me.data.principal ? <PrincipalBindings principal={me.data.principal} title={t("yourBindings")} grant={false} /> : null}
      </div>
      {perms.can("iam.users.list") && (
        <div className="mt-6 grid gap-6 xl:grid-cols-2">
          {me.data.principal && <PrincipalBindings principal={me.data.principal} title={t("yourBindings")} grant={false} />}
          <ExpiringSoon />
        </div>
      )}
    </>
  );
}

function AdminTiles() {
  const t = useT(accessMessages);
  const perms = usePlatformPermissions(["iam.users.list", "iam.audit.read", "iam.serviceTokens.list", "iam.groups.list"]);
  const users = useIamUsers(perms.can("iam.users.list"));
  const audit = useAudit(perms.can("iam.audit.read"));
  const tokens = useServiceTokens(perms.can("iam.serviceTokens.list"));
  const groups = useIamGroups(perms.can("iam.groups.list"));
  const now = Date.now();
  const events = audit.data ?? [];
  const states = (tokens.data ?? []).map((x) => tokenState(x, now));
  const active = states.filter((x) => !x.revoked && x.state !== "stopped").length;
  const soon = states.filter((x) => !x.revoked && x.state === "late").length;
  const tile = (to: string, child: ReactNode) => (
    <Link to={to} className="block rounded-xl hover:ring-2 hover:ring-accent/30 focus-visible:outline-2 focus-visible:outline-accent">
      {child}
    </Link>
  );
  return (
    <div className="grid content-start gap-4 sm:grid-cols-2">
      {tile("/access/users", <StatTile label={t("tileUsers")} value={users.data ? formatNumber(users.data.length) : "—"} hint={t("tileUsersHint")} icon={Users} />)}
      {tile("/access/tokens", <StatTile label={t("tileTokens")} value={tokens.data ? formatNumber(active) : "—"} hint={t("tileTokensHint", { soon })} tone={soon > 0 ? "warn" : undefined} icon={KeyRound} />)}
      {tile("/access/groups", (() => {
        const soon = groups.data ? expiringSoon([], groups.data, now).length : 0;
        return <StatTile label={t("tileGroups")} value={groups.data ? formatNumber(groups.data.length) : "—"} hint={t("tileGroupsHint", { count: soon })} tone={soon > 0 ? "warn" : undefined} icon={UsersRound} />;
      })())}
      {tile("/access/audit", <StatTile label={t("tileAudit")} value={formatNumber(events.filter((e) => (ageSeconds(e.at, now) ?? Infinity) <= 86400).length)} hint={t("tileAuditHint")} icon={ScrollText} />)}
      {tile("/access/bindings", <StatTile label={t("tileBindings")} value={t("tileBindingsValue")} hint={t("tileBindingsHint")} icon={Layers} />)}
      {tile("/access/check", <StatTile label={t("tileCheck")} value={t("tileCheckValue")} hint={t("tileCheckHint")} icon={SearchCheck} />)}
    </div>
  );
}

function ExpiringSoon() {
  const t = useT(accessMessages);
  const users = useIamUsers();
  const groups = useIamGroups();
  const now = Date.now();
  const list = expiringSoon(users.data ?? [], groups.data ?? [], now);
  return (
    <Container title={<span className="inline-flex items-center gap-2"><CalendarClock aria-hidden className="size-4 text-warn" />{t("expiringTitle")}</span>} description={t("expiringDescription")}>
      {users.isError ? (
        <ErrorState error={users.error} onRetry={() => users.refetch()} />
      ) : list.length === 0 ? (
        <p className="text-sm text-fg-muted">{t("expiringNone")}</p>
      ) : (
        <ul className="flex flex-col divide-y divide-line">
          {list.map((e) => {
            const left = (Date.parse(e.expires_at) - now) / 1000;
            const Icon = e.kind === "account" ? UserRound : UsersRound;
            return (
              <li key={`${e.kind}:${e.user}:${e.group?.id ?? ""}`} className="flex flex-wrap items-center gap-3 py-2 text-sm">
                <Icon aria-hidden className="size-4 shrink-0 text-fg-muted" />
                <Link to={`/access/users/${encodeURIComponent(e.user)}`} className="font-medium text-link hover:underline">
                  {e.user}
                </Link>
                <span className="text-fg-muted">
                  {e.kind === "account" ? (
                    t("expiringAccount")
                  ) : (
                    <Link to={`/access/groups/${encodeURIComponent(e.group!.id)}`} className="text-link hover:underline">
                      {t("expiringMembership", { group: e.group!.name })}
                    </Link>
                  )}
                </span>
                <span className="ms-auto">
                  <Badge tone={left <= 86400 ? "bad" : "warn"}>
                    <span title={formatDateTime(e.expires_at)}>{t("endsIn", { time: shortDuration(left) })}</span>
                  </Badge>
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </Container>
  );
}
