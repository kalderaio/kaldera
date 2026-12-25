import { useState, type FormEvent } from "react";
import { Link } from "react-router";
import { formatDateTime, useT } from "@openkaldera/app-sdk";
import { ApiError, useIssueServiceToken, usePlatformPermissions, useRevokeServiceToken, useServiceTokens, type ServiceToken } from "@openkaldera/sdk";
import { ageSeconds, Button, ConfirmDialog, Container, ErrorState, Field, Input, Loading, PageHeader, Pager, Select, shortDuration, StatusBadge, Table, Td, Th, usePaged, When, OneTimeSecret } from "@openkaldera/ui";
import { accessMessages } from "./messages";
import { LIFETIMES, tokenState, validTokenSubject } from "./model";
import { Requires, type T } from "./shared";

export function TokensPage() {
  const t = useT(accessMessages);
  return (
    <>
      <PageHeader title={t("serviceTokens")} description={t("tokensDescription")} />
      <Requires permission="iam.serviceTokens.list">
        <IssueToken />
        <div className="mt-6">
          <IssuedTokens />
        </div>
      </Requires>
    </>
  );
}

/** The expiry a lifetime gives from now, or that "never" is for device tokens. */
function lifetimeHint(t: T, life: string, kind: Kind): string {
  const l = LIFETIMES.find((x) => x.key === life)!;
  if (l.hours === null) return t("neverHint");
  const until = t("expiresOn", { date: formatDateTime(new Date(Date.now() + l.hours * 3_600_000).toISOString(), { dateStyle: "medium" }) });
  return kind === "device" ? until : `${until} ${t("neverDevicesOnly")}`;
}

type Kind = "service" | "device";

function IssueToken() {
  const t = useT(accessMessages);
  const issue = useIssueServiceToken();
  const perms = usePlatformPermissions(["iam.serviceTokens.create"]);
  const [kind, setKind] = useState<Kind>("device");
  const [subject, setSubject] = useState("ST01");
  const [life, setLife] = useState<string>("life1y");
  const [error, setError] = useState<string | null>(null);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const chosen = LIFETIMES.find((l) => l.key === life)!;
    if (!validTokenSubject(kind, subject)) return setError(kind === "service" ? t("badServiceName") : t("badDeviceId"));
    if (chosen.hours === null && kind !== "device") return setError(t("neverOnlyDevices"));
    issue.mutate(
      chosen.hours === null ? { kind, subject: subject.trim(), never_expires: true } : { kind, subject: subject.trim(), ttl_hours: chosen.hours },
      { onError: (err) => setError(err instanceof ApiError ? err.message : t("issueTokenFailed")) },
    );
  };
  const result = issue.data;
  const principal = result ? result.principal || `${kind}:${result.subject}` : "";
  return (
    <Container title={t("issueTitle")} description={t("issueDescription")}>
      <form onSubmit={submit} className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        <Field label={t("tokenKind")}>
          <Select
            value={kind}
            onChange={(e) => {
              const k = e.target.value as Kind;
              setKind(k);
              if (k === "service" && life === "lifeNever") setLife("life1y");
            }}
            options={[
              { value: "device", label: t("kindDevice") },
              { value: "service", label: t("kindService") },
            ]}
          />
        </Field>
        <Field label={t("subject")} hint={kind === "device" ? t("subjectDeviceHint") : t("subjectServiceHint")}>
          <Input value={subject} onChange={(e) => setSubject(e.target.value)} required />
        </Field>
        <Field label={t("validFor")} hint={lifetimeHint(t, life, kind)}>
          <Select value={life} onChange={(e) => setLife(e.target.value)} options={LIFETIMES.map((l) => ({ value: l.key, label: t(l.key), disabled: l.hours === null && kind !== "device" }))} />
        </Field>
        {/* A blank label line, so the button sits in the row of inputs rather than level with the hints below them. */}
        <div className="flex flex-col gap-1.5">
          <span aria-hidden className="h-4" />
          <Button type="submit" variant="primary" size="sm" className="w-full" loading={issue.isPending} disabledReason={perms.reason("iam.serviceTokens.create")}>
            {t("issueToken")}
          </Button>
        </div>
      </form>
      {error && (
        <p role="alert" className="mt-3 text-sm text-bad">
          {error}
        </p>
      )}
      {result && (
        <div className="mt-4 flex flex-col gap-3">
          <OneTimeSecret
            title={result.never_expires ? t("tokenIssuedNever", { subject: principal }) : t("tokenIssued", { subject: principal, expires: formatDateTime(result.expires_at) })}
            secret={result.token}
          />
          <p className="text-sm text-fg-muted">
            {t("tokenGrantHint")}{" "}
            <Link to={`/access/bindings?principal=${encodeURIComponent(principal)}`} className="font-medium text-link hover:underline">
              {t("tokenGrantLink", { principal })}
            </Link>
          </p>
        </div>
      )}
    </Container>
  );
}

function IssuedTokens() {
  const t = useT(accessMessages);
  const tokens = useServiceTokens();
  const revoke = useRevokeServiceToken();
  const perms = usePlatformPermissions(["iam.serviceTokens.revoke"]);
  const [confirm, setConfirm] = useState<ServiceToken | null>(null);
  const now = Date.now();
  const rows = tokens.data ?? [];
  const paged = usePaged(rows, "");
  if (tokens.isPending) return <Loading label={t("issuedTitle")} />;
  if (tokens.isError) return <ErrorState error={tokens.error} onRetry={() => tokens.refetch()} />;
  return (
    <Container title={t("issuedTitle")} description={t("issuedDescription")} flush>
      {rows.length === 0 ? (
        <p className="p-5 text-sm text-fg-muted">{t("noIssued")}</p>
      ) : (
        <>
          <Table label={t("issuedTitle")}>
            <thead>
              <tr>
                <Th>{t("colPrincipal")}</Th>
                <Th>{t("tokenKind")}</Th>
                <Th>{t("colExpiry")}</Th>
                <Th>{t("colIssued")}</Th>
                <Th>{t("colBy")}</Th>
                <Th>
                  <span className="sr-only">{t("colActions")}</span>
                </Th>
              </tr>
            </thead>
            <tbody>
              {paged.rows.map((r) => {
                const { state, revoked } = tokenState(r, now);
                const left = (Date.parse(r.expires_at) - now) / 1000;
                return (
                  <tr key={r.id}>
                    <Td mono>
                      <Link to={`/access/bindings?principal=${encodeURIComponent(r.principal || `${r.kind}:${r.subject}`)}`} className="text-link hover:underline">
                        {r.principal || r.subject}
                      </Link>
                    </Td>
                    <Td>{r.kind === "device" ? t("kindDevice") : r.kind === "service" ? t("kindService") : r.kind || "—"}</Td>
                    <Td>
                      <StatusBadge status={state}>
                        {revoked
                          ? t("revokedAgo", { time: shortDuration(ageSeconds(r.revoked_at, now) ?? 0) })
                          : r.never_expires
                            ? t("neverExpires")
                            : left > 0
                            ? t("expiresIn", { time: shortDuration(left) })
                            : t("expiredAgo", { time: shortDuration(-left) })}
                      </StatusBadge>
                      {revoked && r.revoked_by && <span className="block text-xs text-fg-muted">{t("revokedBy", { who: r.revoked_by })}</span>}
                    </Td>
                    <Td>
                      <When at={r.issued_at} now={now} />
                    </Td>
                    <Td>{r.issued_by}</Td>
                    <Td>
                      {!revoked && (left > 0 || r.never_expires) && (
                        <Button size="sm" variant="danger" onClick={() => setConfirm(r)} disabledReason={perms.reason("iam.serviceTokens.revoke")} aria-label={t("revokeLabel", { subject: r.subject })}>
                          {t("revoke")}
                        </Button>
                      )}
                    </Td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
          <Pager {...paged.pager} noun={t("tokensNoun")} />
        </>
      )}
      <ConfirmDialog
        open={confirm !== null}
        onCancel={() => {
          setConfirm(null);
          revoke.reset();
        }}
        title={t("revokeTitle", { subject: confirm?.subject ?? "" })}
        description={t("revokeBody", { subject: confirm?.principal || confirm?.subject || "" })}
        cancelLabel={t("cancel")}
        confirmLabel={t("revokeConfirm")}
        busy={revoke.isPending}
        error={revoke.error}
        onConfirm={() => confirm && revoke.mutate(confirm.id, { onSuccess: () => setConfirm(null) })}
      />
    </Container>
  );
}
