import { useMemo, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { KeyRound, ShieldOff, Timer } from "lucide-react";
import { formatDateTime, formatNumber, useT } from "@openkaldera/app-sdk";
import {
  ApiError,
  resourceName,
  sessionIssuedAt,
  stationOfTarget,
  useRemoteGrants,
  useRemoteTargets,
  useRequestSshCertificate,
  usePlatformPermissions,
  useRevokeRemoteGrant,
  useSession,
  type RemoteGrant,
  type RemoteTargets,
  type SshCertificate,
} from "@openkaldera/sdk";
import { WhoHasAccess } from "@openkaldera/registry";
import {
  Alert,
  ageSeconds,
  Button,
  ConfirmDialog,
  Container,
  CopyButton,
  EmptyState,
  ErrorState,
  FormField,
  Loading,
  OneTimeSecret,
  PageHeader,
  Pager,
  Select,
  shortDuration,
  StatTile,
  StatusBadge,
  Table,
  tabId,
  Tabs,
  Td,
  Textarea,
  Th,
  Timeline,
  useNow,
  usePaged,
  When,
} from "@openkaldera/ui";
import { accessMessages } from "./messages";
import { checkPublicKey, DURATIONS, grantLanes, grantMinutes, grantState, keyName, signInTooOld, sshCommand, timeLeft, type KeyCheck } from "./remote";
import type { T } from "./shared";

const WEEK = 7 * 86_400_000;
const TABS = ["request", "grants", "who"] as const;
type Tab = (typeof TABS)[number];
const TAB_LABEL = { request: "raRequestTitle", grants: "raGrantsTitle", who: "raTabWho" } as const;
type KeyProblem = Exclude<KeyCheck, "ok">;

export function RemoteAccessPage() {
  const t = useT(accessMessages);
  return (
    <>
      <PageHeader title={t("raTitle")} description={t("raDescription")} />
      <RemoteAccess />
    </>
  );
}

/** Asking for access is for anyone given a target; the grants of everyone are for the platform's owners. */
function RemoteAccess() {
  const t = useT(accessMessages);
  const targets = useRemoteTargets();
  const perms = usePlatformPermissions(["access.grants.list"]);
  const [params, setParams] = useSearchParams();
  if (targets.isPending || perms.pending) return <Loading label={t("raTitle")} />;
  if (targets.isError) return <ErrorState error={targets.error} onRetry={() => targets.refetch()} />;
  const none = targets.data.targets.length === 0;
  const tabs = TABS.filter((x) => (x === "grants" ? perms.can("access.grants.list") : x === "who" ? !none : true));
  const tab: Tab = tabs.find((x) => x === params.get("tab")) ?? "request";
  const setTab = (x: Tab) => setParams((p) => { p.set("tab", x); return p; }, { replace: true });
  return (
    <>
      {tabs.length > 1 && <Tabs label={t("raTitle")} panelId="remote-access" value={tab} onChange={setTab} tabs={tabs.map((id) => ({ id, label: t(TAB_LABEL[id]) }))} />}
      <div {...(tabs.length > 1 ? { role: "tabpanel", id: "remote-access", "aria-labelledby": tabId("remote-access", tab), className: "mt-5" } : {})}>
      {tab === "grants" && <GrantsOverview targets={targets.data} />}
      {tab === "who" && <TargetAccess targets={targets.data} />}
      {/* Stays mounted: an issued certificate is shown only once. */}
      <div hidden={tab !== "request"}>
      {none ? (
        <Container title={t("raRequestTitle")}>
          <EmptyState headingLevel={3} title={t("raNoTargets")} description={t("raNoTargetsBody")} />
        </Container>
      ) : (
        <RequestAccess targets={targets.data} />
      )}
      </div>
      </div>
    </>
  );
}

function GrantsOverview({ targets }: { targets: RemoteTargets }) {
  const t = useT(accessMessages);
  const now = useNow(15_000);
  const [since] = useState(() => new Date(Date.now() - WEEK).toISOString());
  const grants = useRemoteGrants(since);
  const revoke = useRevokeRemoteGrant();
  const [confirm, setConfirm] = useState<RemoteGrant | null>(null);
  const labelOf = (id: string) => {
    const station = stationOfTarget(id);
    return station ? t("raStationTarget", { station }) : (targets.targets.find((x) => x.id === id)?.label ?? id);
  };

  if (grants.isPending) return <Loading label={t("raTitle")} />;
  if (grants.isError) return <ErrorState error={grants.error} onRetry={() => grants.refetch()} />;
  const rows = grants.data;
  const active = rows.filter((g) => grantState(g, now) === "active");
  return (
    <div className="flex flex-col gap-6">
      <div className="grid gap-4 sm:grid-cols-3">
        <StatTile label={t("raTileActive")} value={formatNumber(active.length)} hint={t("raTileActiveHint", { people: new Set(active.map((g) => g.subject)).size })} icon={KeyRound} tone={active.length ? "info" : undefined} />
        <StatTile label={t("raTileWeek")} value={formatNumber(rows.length)} hint={t("raTileWeekHint", { people: new Set(rows.map((g) => g.subject)).size })} icon={Timer} />
        <StatTile label={t("raTileRevoked")} value={formatNumber(rows.filter((g) => g.revoked_at).length)} hint={t("raTileRevokedHint")} icon={ShieldOff} />
      </div>

      <ActiveGrants grants={active} now={now} labelOf={labelOf} onRevoke={setConfirm} />

      <Container title={t("raTimelineTitle")} description={t("raTimelineDescription")}>
        {rows.length === 0 ? (
          <p className="text-sm text-fg-muted">{t("raNoGrants7d")}</p>
        ) : (
          <Timeline label={t("raTimelineLabel")} from={now - WEEK} to={now} lanes={grantLanes(rows, now - WEEK, (g) => segmentText(t, g, labelOf(g.target)))} />
        )}
      </Container>

      <GrantsTable grants={rows} now={now} labelOf={labelOf} onRevoke={setConfirm} />

      <ConfirmDialog
        open={confirm !== null}
        onCancel={() => {
          setConfirm(null);
          revoke.reset();
        }}
        title={t("raRevokeTitle", { subject: confirm?.subject ?? "" })}
        description={t("raRevokeBody", { target: confirm ? labelOf(confirm.target) : "", reason: confirm?.reason ?? "" })}
        cancelLabel={t("cancel")}
        confirmLabel={t("raRevokeConfirm")}
        busy={revoke.isPending}
        error={revoke.error}
        onConfirm={() => confirm && revoke.mutate(confirm.id, { onSuccess: () => setConfirm(null) })}
      />
    </div>
  );
}

function segmentText(t: T, g: RemoteGrant, target: string): string {
  const duration = shortDuration(grantMinutes(g) * 60);
  return g.revoked_at
    ? t("raSegmentRevoked", { target, duration, reason: g.reason, who: g.revoked_by || "—" })
    : t("raSegment", { target, duration, reason: g.reason });
}

function ActiveGrants({ grants, now, labelOf, onRevoke }: { grants: RemoteGrant[]; now: number; labelOf: (id: string) => string; onRevoke: (g: RemoteGrant) => void }) {
  const t = useT(accessMessages);
  return (
    <Container title={t("raActiveTitle")} description={t("raActiveDescription")}>
      {grants.length === 0 ? (
        <p className="text-sm text-fg-muted">{t("raNoActive")}</p>
      ) : (
        <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {grants.map((g) => {
            const left = timeLeft(g, now);
            const total = shortDuration(grantMinutes(g) * 60);
            return (
              <li key={g.id} className="flex min-w-0 flex-col gap-2 rounded-lg border border-line bg-surface-2/40 p-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="truncate text-sm font-medium text-fg" title={g.subject}>
                      {g.subject}
                    </div>
                    <div className="truncate text-xs text-fg-muted" title={g.reason}>
                      {labelOf(g.target)} · {g.reason}
                    </div>
                  </div>
                  <Button size="sm" variant="danger" onClick={() => onRevoke(g)} aria-label={t("raRevokeLabel", { subject: g.subject })}>
                    {t("revoke")}
                  </Button>
                </div>
                <div
                  role="meter"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.round(left.fraction * 100)}
                  aria-label={t("raTimeLeftLabel", { subject: g.subject, time: shortDuration(left.seconds), total })}
                  className="h-2 overflow-hidden rounded-full bg-surface-2"
                >
                  <div className={left.seconds <= 600 ? "h-full rounded-full bg-warn" : "h-full rounded-full bg-ok"} style={{ width: `${Math.max(2, left.fraction * 100)}%` }} />
                </div>
                <div className="flex justify-between text-xs text-fg-muted">
                  <span>{t("raEndsIn", { time: shortDuration(left.seconds) })}</span>
                  <span>{t("raOfTotal", { total })}</span>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </Container>
  );
}

function RequestAccess({ targets }: { targets: RemoteTargets }) {
  const t = useT(accessMessages);
  const request = useRequestSshCertificate();
  const { signOut } = useSession();
  const navigate = useNavigate();
  const file = useRef<HTMLInputElement>(null);
  const [target, setTarget] = useState(targets.targets[0]?.id ?? "");
  const [key, setKey] = useState("");
  const [name, setName] = useState("id_ed25519");
  const [reason, setReason] = useState("");
  const [minutes, setMinutes] = useState(targets.duration_minutes.default);
  const [touched, setTouched] = useState(false);
  const [keyError, setKeyError] = useState<KeyProblem | null>(null);
  const now = useNow(30_000);
  const stale = signInTooOld(sessionIssuedAt(), targets.fresh_session_minutes, now);
  const durations = DURATIONS.filter((m) => m >= targets.duration_minutes.min && m <= targets.duration_minutes.max);

  const keyCheck = checkPublicKey(key);
  const reasonLength = [...reason.trim()].length;
  const reasonError = !touched ? null : reasonLength < 8 ? t("raReasonShort") : reasonLength > 500 ? t("raReasonLong") : null;
  const shownKeyError: KeyProblem | null = keyError ?? (touched && keyCheck !== "ok" ? keyCheck : null);

  const readFile = async (f: File | undefined) => {
    if (!f) return;
    const text = f.size > 16_384 ? "" : await f.text();
    if (checkPublicKey(text) === "private") {
      setKey("");
      setKeyError("private");
    } else {
      setKey(text.trim());
      setKeyError(null);
      setName(keyName(f.name));
    }
    if (file.current) file.current.value = "";
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (keyCheck === "private") {
      setKey("");
      setKeyError("private");
      return;
    }
    if (keyCheck !== "ok" || reasonLength < 8 || reasonLength > 500) return;
    request.mutate({ target, public_key: key.trim(), reason: reason.trim(), duration_minutes: minutes });
  };

  const err = request.error;
  const needsSignIn = stale || (err instanceof ApiError && err.status === 401);
  const signInAgain = () => {
    signOut();
    navigate("/sign-in");
  };
  return (
    <Container title={t("raRequestTitle")} description={t("raRequestDescription")}>
      {needsSignIn && (
        <div className="mb-4">
          <Alert
            type="warning"
            header={t("raStaleTitle")}
            action={
              <Button size="sm" variant="primary" onClick={signInAgain}>
                {t("raSignInAgain")}
              </Button>
            }
          >
            {t("raStaleBody", { minutes: targets.fresh_session_minutes })}
          </Alert>
        </div>
      )}
      <form onSubmit={submit} noValidate className="grid gap-4 lg:grid-cols-2">
        <div className="flex flex-col gap-4">
          <FormField label={t("raTarget")} description={hostsText(t, targets, target)} stretch>
            <Select value={target} onChange={(e) => setTarget(e.target.value)} options={targets.targets.map((x) => ({ value: x.id, label: x.label }))} />
          </FormField>
          <FormField
            label={t("raPublicKey")}
            description={t("raPublicKeyHint")}
            errorText={shownKeyError ? t(`raKey_${shownKeyError}`) : null}
            stretch
          >
            <Textarea
              value={key}
              onChange={(e) => {
                setKey(e.target.value);
                setKeyError(null);
              }}
              rows={3}
              spellCheck={false}
              autoComplete="off"
              placeholder={t("raPublicKeyPlaceholder")}
              className="font-mono text-xs"
              invalid={!!shownKeyError}
            />
          </FormField>
          <div>
            <input ref={file} type="file" accept=".pub" className="sr-only" tabIndex={-1} aria-hidden onChange={(e) => readFile(e.target.files?.[0])} />
            <Button type="button" size="sm" variant="secondary" onClick={() => file.current?.click()}>
              {t("raChooseFile")}
            </Button>
          </div>
        </div>
        <div className="flex flex-col gap-4">
          <FormField label={t("raReason")} description={t("raReasonHint")} errorText={reasonError} stretch>
            <Textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} maxLength={500} invalid={!!reasonError} />
          </FormField>
          <FormField label={t("raDuration")} description={t("raDurationHint", { until: formatDateTime(now + minutes * 60_000, { timeStyle: "short" }) })} stretch>
            <Select value={String(minutes)} onChange={(e) => setMinutes(Number(e.target.value))} options={durations.map((m) => ({ value: String(m), label: shortDuration(m * 60) }))} />
          </FormField>
          <div className="flex justify-end">
            <Button type="submit" variant="primary" loading={request.isPending} disabled={stale}>
              {t("raSubmit")}
            </Button>
          </div>
        </div>
      </form>
      {err && !(err instanceof ApiError && err.status === 401) && (
        <p role="alert" className="mt-3 text-sm text-bad">
          {err instanceof ApiError ? err.message : t("raRequestFailed")}
        </p>
      )}
      {request.data && <Issued result={request.data} name={name} label={targets.targets.find((x) => x.id === request.data.grant.target)?.label ?? request.data.grant.target} />}
    </Container>
  );
}

function hostsText(t: T, targets: RemoteTargets, id: string): string {
  const hosts = targets.targets.find((x) => x.id === id)?.hosts ?? [];
  return hosts.length ? t("raHosts", { hosts: hosts.join(", ") }) : t("raNoHosts");
}

function download(fileName: string, text: string) {
  const url = URL.createObjectURL(new Blob([text.endsWith("\n") ? text : `${text}\n`], { type: "text/plain" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function Issued({ result, name, label }: { result: SshCertificate; name: string; label: string }) {
  const t = useT(accessMessages);
  const certFile = `${name}-cert.pub`;
  const command = useMemo(() => sshCommand(result.login, result.hosts[0] ?? "<host>", name), [result, name]);
  return (
    <div className="mt-5 flex flex-col gap-4">
      <OneTimeSecret title={t("raResultTitle", { target: label, expires: formatDateTime(result.expires_at) })} secret={result.certificate}>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <Button size="sm" variant="primary" onClick={() => download(certFile, result.certificate)}>
            {t("raDownload", { file: certFile })}
          </Button>
          <span className="text-xs text-fg-muted">{t("raResultSaveNow")}</span>
        </div>
      </OneTimeSecret>
      <ol className="flex list-decimal flex-col gap-3 ps-5 text-sm text-fg">
        <li>{t("raStep1")}</li>
        <li>{t("raStep2", { file: certFile })}</li>
        <li>
          {t("raStep3")}
          <Snippet text={result.known_hosts_line} label={t("raCopyKnownHosts")} />
        </li>
        <li>
          {t("raStep4")}
          <Snippet text={command} label={t("raCopyCommand")} />
          {result.hosts.length > 1 && <span className="mt-1 block text-xs text-fg-muted">{t("raHosts", { hosts: result.hosts.join(", ") })}</span>}
        </li>
      </ol>
    </div>
  );
}

function Snippet({ text, label }: { text: string; label: string }) {
  return (
    <div className="mt-1.5 flex items-start gap-2">
      <code translate="no" className="block min-w-0 flex-1 select-all break-all rounded-md bg-surface-2 p-2 font-mono text-xs text-fg">
        {text}
      </code>
      <CopyButton text={text} label={label} />
    </div>
  );
}

function GrantsTable({ grants, now, labelOf, onRevoke }: { grants: RemoteGrant[]; now: number; labelOf: (id: string) => string; onRevoke: (g: RemoteGrant) => void }) {
  const t = useT(accessMessages);
  const paged = usePaged(grants, "");
  return (
    <Container title={t("raGrantsTitle")} description={t("raGrantsDescription")} flush>
      {grants.length === 0 ? (
        <p className="p-5 text-sm text-fg-muted">{t("raNoGrants7d")}</p>
      ) : (
        <>
          <Table label={t("raGrantsTitle")}>
            <thead>
              <tr>
                <Th>{t("raColWho")}</Th>
                <Th>{t("raColTarget")}</Th>
                <Th>{t("raColReason")}</Th>
                <Th>{t("raColState")}</Th>
                <Th>{t("raColIssued")}</Th>
                <Th>{t("raColKey")}</Th>
                <Th>
                  <span className="sr-only">{t("colActions")}</span>
                </Th>
              </tr>
            </thead>
            <tbody>
              {paged.rows.map((g) => {
                const state = grantState(g, now);
                const station = stationOfTarget(g.target);
                return (
                  <tr key={g.id}>
                    <Td>{g.subject}</Td>
                    <Td>
                      {station ? (
                        <Link to={`/stations/${encodeURIComponent(station)}?tab=remote`} className="text-link hover:underline">
                          {labelOf(g.target)}
                        </Link>
                      ) : (
                        labelOf(g.target)
                      )}
                    </Td>
                    <Td>
                      <span className="line-clamp-2 max-w-xs break-words">{g.reason}</span>
                    </Td>
                    <Td>
                      <StatusBadge status={state === "active" ? "ok" : state === "revoked" ? "stopped" : "unknown"}>
                        {state === "active"
                          ? t("raStateActive", { time: shortDuration(timeLeft(g, now).seconds) })
                          : state === "revoked"
                            ? t("raStateRevoked", { time: shortDuration(ageSeconds(g.revoked_at, now) ?? 0) })
                            : t("raStateExpired", { time: shortDuration(ageSeconds(g.expires_at, now) ?? 0) })}
                      </StatusBadge>
                      <span className="block text-xs text-fg-muted">
                        {state === "revoked" && g.revoked_by ? t("revokedBy", { who: g.revoked_by }) : t("raFor", { duration: shortDuration(grantMinutes(g) * 60) })}
                      </span>
                    </Td>
                    <Td>
                      <When at={g.issued_at} now={now} />
                    </Td>
                    <Td mono>
                      <span className="block max-w-[14rem] truncate" title={`${g.fingerprint} · ${g.key_id}`}>
                        {g.fingerprint}
                      </span>
                    </Td>
                    <Td>
                      {state === "active" && (
                        <Button size="sm" variant="danger" onClick={() => onRevoke(g)} aria-label={t("raRevokeLabel", { subject: g.subject })}>
                          {t("revoke")}
                        </Button>
                      )}
                    </Td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
          <Pager {...paged.pager} noun={t("raGrantsNoun")} />
        </>
      )}
    </Container>
  );
}

/** Who may ask for access to each target, and who owns it. */
function TargetAccess({ targets }: { targets: RemoteTargets }) {
  const t = useT(accessMessages);
  const [target, setTarget] = useState(targets.targets[0]?.id ?? "");
  const chosen = targets.targets.find((x) => x.id === target);
  if (!chosen) return null;
  return (
    <div className="flex flex-col gap-3">
      <div className="max-w-sm">
        <FormField label={t("raAccessTarget")}>
          <Select value={target} onChange={(e) => setTarget(e.target.value)} options={targets.targets.map((x) => ({ value: x.id, label: x.label }))} />
        </FormField>
      </div>
      <WhoHasAccess key={chosen.id} resource={chosen.name || resourceName("access_target", chosen.id)} label={chosen.label} />
    </div>
  );
}
