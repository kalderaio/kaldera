import { useState, type ReactNode } from "react";
import { Plus, Trash2 } from "lucide-react";
import { formatDateTime, useT } from "@openkaldera/app-sdk";
import {
  ErrorLine,
  MethodArt,
  mfaErrorText,
  mfaMessages,
  PasskeyNameForm,
  RecoveryCodes,
  TotpSetup,
  useEnrolPasskey,
  useEnrolTotp,
  useMfaAction,
  useMyMfa,
  useRegenerateRecoveryCodes,
  useRemovePasskey,
  useRemoveTotp,
  useTotpOptions,
  webauthnSupported,
  type MyMfa,
  type Passkey,
  type TotpOptions,
} from "@openkaldera/sdk";
import { Badge, Button, ConfirmDialog, Container, ErrorState, Flashbar, formatRelative, Loading, Table, Td, Th } from "@openkaldera/ui";

const date = (iso: string) => formatDateTime(iso, { dateStyle: "medium" });

/** Your second factors: passkeys, an authenticator app and recovery codes. Changes ask for a recent second factor. */
export function SecurityCard() {
  const t = useT(mfaMessages);
  const q = useMyMfa();
  const [codes, setCodes] = useState<string[] | null>(null);
  const [notice, setNotice] = useState("");
  const shown = (r: { recovery_codes: string[] }, text: string) => {
    if (r.recovery_codes.length > 0) setCodes(r.recovery_codes);
    setNotice(text);
  };
  if (q.isPending) return <Loading />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const m = q.data;
  return (
    <Container
      title={t("securityTitle")}
      description={t("securityDescription")}
      actions={
        <>
          <Badge tone={m.enrolled ? "ok" : "neutral"}>{m.enrolled ? t("statusOn") : t("statusOff")}</Badge>
          <Badge tone={m.required ? "warn" : "neutral"}>{m.required ? t("policyRequired") : t("policyOptional")}</Badge>
        </>
      }
    >
      <div className="flex max-w-3xl flex-col gap-2">
        {m.required && !m.enrolled && <Flashbar tone="warn" title={t("requiredNotEnrolled")} />}
        {codes && <RecoveryCodes codes={codes} onDone={() => setCodes(null)} doneLabel={t("done")} />}
        <p role="status" className="sr-only">
          {notice}
        </p>
        <Passkeys m={m} onAdded={(r) => shown(r, t("passkeyAdded"))} />
        <AuthenticatorApp m={m} onAdded={(r) => shown(r, t("appAdded"))} />
        <Codes m={m} onCodes={setCodes} />
      </div>
    </Container>
  );
}

function Method({ art, title, hint, children, aside }: { art: "passkey" | "app" | "codes"; title: string; hint: string; children?: ReactNode; aside?: ReactNode }) {
  return (
    <section className="flex gap-4 border-t border-line py-4 first-of-type:border-t-0">
      <MethodArt kind={art} />
      <div className="flex min-w-0 flex-1 flex-col gap-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <h3 className="text-sm font-semibold text-fg">{title}</h3>
            <p className="text-xs text-fg-muted">{hint}</p>
          </div>
          {aside}
        </div>
        {children}
      </div>
    </section>
  );
}

function Passkeys({ m, onAdded }: { m: MyMfa; onAdded: (r: { recovery_codes: string[] }) => void }) {
  const t = useT(mfaMessages);
  const enrol = useEnrolPasskey();
  const remove = useRemovePasskey();
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<Passkey | null>(null);
  const canAdd = m.passkeys_available && webauthnSupported();
  return (
    <Method
      art="passkey"
      title={t("passkeysTitle")}
      hint={t("passkeysHint")}
      aside={
        canAdd &&
        !adding && (
          <Button size="sm" onClick={() => setAdding(true)}>
            <Plus aria-hidden className="size-3.5" />
            {t("addPasskey")}
          </Button>
        )
      }
    >
      {!canAdd && <p className="text-xs text-fg-muted">{t("passkeysUnavailable")}</p>}
      {m.passkeys.length === 0 ? (
        <p className="text-sm text-fg-muted">{t("passkeysNone")}</p>
      ) : (
        <Table label={t("passkeysTitle")}>
          <thead>
            <tr>
              <Th>{t("colName")}</Th>
              <Th>{t("colAdded")}</Th>
              <Th>{t("colLastUsed")}</Th>
              <Th>{t("colSynced")}</Th>
              <Th>
                <span className="sr-only">{t("remove")}</span>
              </Th>
            </tr>
          </thead>
          <tbody>
            {m.passkeys.map((p) => (
              <tr key={p.id}>
                <Td className="font-medium text-fg">{p.name || p.id}</Td>
                <Td>{date(p.created_at)}</Td>
                <Td>{p.last_used_at ? <span title={formatDateTime(p.last_used_at)}>{formatRelative(p.last_used_at)}</span> : <span className="text-fg-muted">{t("neverUsed")}</span>}</Td>
                <Td>
                  <Badge tone={p.synced ? "info" : "neutral"}>{p.synced ? t("syncedYes") : t("syncedNo")}</Badge>
                </Td>
                <Td className="text-end">
                  <Button size="sm" variant="ghost" aria-label={t("removePasskey", { name: p.name || p.id })} onClick={() => setRemoving(p)}>
                    <Trash2 aria-hidden className="size-3.5" />
                    {t("remove")}
                  </Button>
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
      {adding && (
        <div className="rounded-lg border border-line p-4">
          <PasskeyNameForm
            autoFocus
            onCreate={async (name) => {
              const r = await enrol.mutateAsync(name);
              setAdding(false);
              onAdded(r);
            }}
          />
          <Button size="sm" variant="ghost" className="mt-2" onClick={() => setAdding(false)}>
            {t("cancel")}
          </Button>
        </div>
      )}
      <ConfirmDialog
        open={!!removing}
        title={t("removePasskeyTitle", { name: removing?.name || removing?.id || "" })}
        description={t("removePasskeyBody")}
        confirmLabel={t("remove")}
        cancelLabel={t("cancel")}
        busy={remove.isPending}
        error={remove.error ? mfaErrorText(remove.error) : undefined}
        onConfirm={() => removing && remove.mutate(removing.id, { onSuccess: () => setRemoving(null) })}
        onCancel={() => {
          remove.reset();
          setRemoving(null);
        }}
      />
    </Method>
  );
}

function AuthenticatorApp({ m, onAdded }: { m: MyMfa; onAdded: (r: { recovery_codes: string[] }) => void }) {
  const t = useT(mfaMessages);
  const options = useTotpOptions();
  const enrol = useEnrolTotp();
  const remove = useRemoveTotp();
  const a = useMfaAction();
  const [setup, setSetup] = useState<TotpOptions | null>(null);
  const [confirm, setConfirm] = useState(false);
  const status = m.totp
    ? [t("appSince", { time: date(m.totp.created_at) }), m.totp.last_used_at && t("appLastUsed", { time: formatRelative(m.totp.last_used_at) })].filter(Boolean).join(", ")
    : t("appNone");
  return (
    <Method
      art="app"
      title={t("appTitle")}
      hint={t("appHint")}
      aside={
        m.totp ? (
          <Button size="sm" variant="danger" onClick={() => setConfirm(true)}>
            <Trash2 aria-hidden className="size-3.5" />
            {t("removeApp")}
          </Button>
        ) : (
          !setup && (
            <Button size="sm" loading={a.busy === "options"} onClick={() => void a.run("options", async () => setSetup(await options.mutateAsync()))}>
              {t("setUpApp")}
            </Button>
          )
        )
      }
    >
      <p className="text-sm text-fg">{status}</p>
      {a.error && <ErrorLine>{a.error}</ErrorLine>}
      {setup && !m.totp && (
        <div className="rounded-lg border border-line p-4">
          <TotpSetup
            options={setup}
            onConfirm={async (code) => {
              const r = await enrol.mutateAsync({ challengeId: setup.challenge_id, code });
              setSetup(null);
              onAdded(r);
            }}
          />
          <Button size="sm" variant="ghost" className="mt-2" onClick={() => setSetup(null)}>
            {t("cancel")}
          </Button>
        </div>
      )}
      <ConfirmDialog
        open={confirm}
        title={t("removeAppTitle")}
        description={t("removeAppBody")}
        confirmLabel={t("remove")}
        cancelLabel={t("cancel")}
        busy={remove.isPending}
        error={remove.error ? mfaErrorText(remove.error) : undefined}
        onConfirm={() => remove.mutate(undefined, { onSuccess: () => setConfirm(false) })}
        onCancel={() => {
          remove.reset();
          setConfirm(false);
        }}
      />
    </Method>
  );
}

function Codes({ m, onCodes }: { m: MyMfa; onCodes: (c: string[]) => void }) {
  const t = useT(mfaMessages);
  const regen = useRegenerateRecoveryCodes();
  const [confirm, setConfirm] = useState(false);
  if (!m.enrolled) return null;
  return (
    <Method
      art="codes"
      title={t("codesSectionTitle")}
      hint={t("codesHint")}
      aside={
        <Button size="sm" onClick={() => setConfirm(true)}>
          {t("regenerate")}
        </Button>
      }
    >
      <p className={`text-sm ${m.recovery_codes_remaining <= 2 ? "font-medium text-warn" : "text-fg"}`}>{t("codesRemaining", { count: m.recovery_codes_remaining })}</p>
      <ConfirmDialog
        open={confirm}
        tone="primary"
        title={t("regenerateTitle")}
        description={t("regenerateBody")}
        confirmLabel={t("regenerate")}
        cancelLabel={t("cancel")}
        busy={regen.isPending}
        error={regen.error ? mfaErrorText(regen.error) : undefined}
        onConfirm={() =>
          regen.mutate(undefined, {
            onSuccess: (c) => {
              setConfirm(false);
              onCodes(c);
            },
          })
        }
        onCancel={() => {
          regen.reset();
          setConfirm(false);
        }}
      />
    </Method>
  );
}
