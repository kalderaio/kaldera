import { useRef, useState, type FormEvent } from "react";
import { useNavigate } from "react-router";
import { KeyRound, Network, Timer, UserRound } from "lucide-react";
import { formatDateTime, useT } from "@openkaldera/app-sdk";
import {
  ApiError,
  checkPublicKey,
  keyName,
  sessionIssuedAt,
  signInTooOld,
  sshCommand,
  useEndStationSession,
  useOpenStationSession,
  useRemoteTargets,
  useSession,
  usePermissions,
  useStationSessions,
  type KeyCheck,
  type RemoteTargets,
  type StationRow,
  type StationSession,
  type StationSessionResult,
} from "@openkaldera/sdk";
import {
  Alert,
  Button,
  ConfirmDialog,
  Container,
  CopyButton,
  EmptyState,
  ErrorState,
  FormField,
  Loading,
  OneTimeSecret,
  Select,
  shortDuration,
  StatTile,
  Textarea,
  useNow,
  type Tone,
} from "@openkaldera/ui";
import { countdown, REMOTE_DURATIONS, remoteLive, type RemoteLive } from "./model";
import { stationsMessages } from "./messages";

type KeyProblem = Exclude<KeyCheck, "ok">;

const LIVE_TONE: Record<RemoteLive, Tone> = { waiting: "neutral", joining: "info", connected: "ok", failed: "bad", refused: "warn" };

/** A time-limited shell on the station through the private network, for those who may open one. */
export function StationRemotePanel({ station, resource }: { station: StationRow; resource: string | undefined }) {
  const t = useT(stationsMessages);
  const now = useNow(1000);
  const targets = useRemoteTargets();
  const listing = usePermissions(resource, ["access.stationSessions.list"]);
  const canList = listing.can("access.stationSessions.list");
  const sessions = useStationSessions(station.station_id, true, canList);
  const open = useOpenStationSession();
  const [name, setName] = useState("id_ed25519");

  if (targets.isPending || listing.pending || (canList && sessions.isPending)) return <Loading label={t("remote")} />;
  if (targets.isError) return <ErrorState error={targets.error} onRetry={() => targets.refetch()} />;
  if (sessions.isError && !(sessions.error instanceof ApiError && sessions.error.status === 503)) {
    return <ErrorState error={sessions.error} onRetry={() => sessions.refetch()} />;
  }
  if (!targets.data.stations.enabled) return <EmptyState title={t("raOffTitle")} description={t("raOffBody")} />;

  // Until the list catches up, the session just opened is the active one.
  const result = open.data?.session.station === station.station_id && Date.parse(open.data.session.until) > now ? open.data : null;
  const active = (sessions.data ?? []).find((s) => s.state === "active" && Date.parse(s.until) > now) ?? result?.session ?? null;
  return (
    <div className="flex flex-col gap-6">
      {active ? (
        <LiveSession session={active} station={station} now={now} onEnded={() => open.reset()} />
      ) : (
        <RequestForm station={station} targets={targets.data} onName={setName} open={open} />
      )}
      {result && active?.id === result.session.id && <Issued result={result} name={name} />}
    </div>
  );
}

function LiveSession({ session, station, now, onEnded }: { session: StationSession; station: StationRow; now: number; onEnded: () => void }) {
  const t = useT(stationsMessages);
  const end = useEndStationSession();
  const [confirm, setConfirm] = useState(false);
  const live = remoteLive(session.id, station.remote_access);
  const left = Math.max(0, Date.parse(session.until) - now);
  const total = Math.max(1, Date.parse(session.until) - Date.parse(session.created_at));
  const until = formatDateTime(session.until, { timeStyle: "short" });
  const detail = station.remote_access?.detail ?? "";
  return (
    <Container
      title={t("raLiveTitle", { host: session.hostname })}
      description={t("raLiveBy", { who: session.subject, reason: session.reason })}
      actions={
        <Button variant="danger" onClick={() => setConfirm(true)}>
          {t("raEndNow")}
        </Button>
      }
    >
      <div className="grid gap-4 sm:grid-cols-3">
        <StatTile
          label={t("raStateLabel")}
          value={<span role="status">{t(`raState_${live}`, { until })}</span>}
          hint={live === "failed" ? t("raFailedHint", { detail }) : t(`raStateHint_${live}`)}
          tone={LIVE_TONE[live]}
          icon={Network}
        />
        <StatTile
          label={t("raTimeLeft")}
          value={
            <span role="timer" aria-label={t("raLeftLabel", { time: countdown(left) })} className="font-mono tabular-nums">
              {countdown(left)}
            </span>
          }
          hint={
            <span className="flex flex-col gap-1">
              <span
                role="meter"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round((left / total) * 100)}
                aria-label={t("raShareLeft")}
                className="block h-1.5 overflow-hidden rounded-full bg-surface-2"
              >
                <span className={left <= 300_000 ? "block h-full rounded-full bg-warn" : "block h-full rounded-full bg-ok"} style={{ width: `${Math.max(2, (left / total) * 100)}%` }} />
              </span>
              {t("raEndsAt", { until, total: shortDuration(total / 1000) })}
            </span>
          }
          icon={Timer}
        />
        <StatTile label={t("raOpenedBy")} value={<span className="break-all text-base">{session.subject}</span>} hint={t("raJoins", { count: session.joins })} icon={UserRound} />
      </div>
      <ConfirmDialog
        open={confirm}
        title={t("raEndTitle", { station: station.station_id })}
        description={t("raEndBody")}
        cancelLabel={t("raCancel")}
        confirmLabel={t("raEndNow")}
        busy={end.isPending}
        error={end.error ? t("raEndFailed", { error: end.error.message }) : null}
        onCancel={() => {
          setConfirm(false);
          end.reset();
        }}
        onConfirm={() =>
          end.mutate(session.id, {
            onSuccess: () => {
              setConfirm(false);
              onEnded();
            },
          })
        }
      />
    </Container>
  );
}

function RequestForm({ station, targets, onName, open }: { station: StationRow; targets: RemoteTargets; onName: (name: string) => void; open: ReturnType<typeof useOpenStationSession> }) {
  const t = useT(stationsMessages);
  const { signOut } = useSession();
  const navigate = useNavigate();
  const file = useRef<HTMLInputElement>(null);
  const bounds = targets.stations.duration_minutes;
  const [key, setKey] = useState("");
  const [reason, setReason] = useState("");
  const [minutes, setMinutes] = useState(bounds.default);
  const [touched, setTouched] = useState(false);
  const [keyError, setKeyError] = useState<KeyProblem | null>(null);
  const now = useNow(30_000);
  const stale = signInTooOld(sessionIssuedAt(), targets.fresh_session_minutes, now);
  const durations = REMOTE_DURATIONS.filter((m) => m >= bounds.min && m <= bounds.max);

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
      onName(keyName(f.name));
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
    open.mutate({ station: station.station_id, public_key: key.trim(), reason: reason.trim(), duration_minutes: minutes });
  };

  const err = open.error;
  const needsSignIn = stale || (err instanceof ApiError && err.status === 401);
  return (
    <Container title={t("raRequestTitle", { station: station.station_id })} description={t("raRequestDescription")}>
      {needsSignIn && (
        <div className="mb-4">
          <Alert
            type="warning"
            header={t("raStaleTitle")}
            action={
              <Button
                size="sm"
                variant="primary"
                onClick={() => {
                  signOut();
                  navigate("/sign-in");
                }}
              >
                {t("raSignInAgain")}
              </Button>
            }
          >
            {t("raStaleBody", { minutes: targets.fresh_session_minutes })}
          </Alert>
        </div>
      )}
      {station.remote_access?.state === "refused" && (
        <div className="mb-4">
          <Alert type="warning" header={t("raState_refused")}>
            {t("raStateHint_refused")}
          </Alert>
        </div>
      )}
      <form onSubmit={submit} noValidate className="grid gap-4 lg:grid-cols-2">
        <div className="flex flex-col gap-4">
          <FormField label={t("raReason")} description={t("raReasonHint")} errorText={reasonError} stretch>
            <Textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} maxLength={500} invalid={!!reasonError} />
          </FormField>
          <FormField label={t("raDuration")} description={t("raDurationHint", { until: formatDateTime(now + minutes * 60_000, { timeStyle: "short" }) })} stretch>
            <Select value={String(minutes)} onChange={(e) => setMinutes(Number(e.target.value))} options={durations.map((m) => ({ value: String(m), label: shortDuration(m * 60) }))} />
          </FormField>
        </div>
        <div className="flex flex-col gap-4">
          <FormField label={t("raPublicKey")} description={t("raPublicKeyHint")} errorText={shownKeyError ? t(`raKey_${shownKeyError}`) : null} stretch>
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
          <div className="flex flex-wrap items-center justify-between gap-3">
            <input ref={file} type="file" accept=".pub" className="sr-only" tabIndex={-1} aria-hidden onChange={(e) => readFile(e.target.files?.[0])} />
            <Button type="button" size="sm" variant="secondary" onClick={() => file.current?.click()}>
              {t("raChooseFile")}
            </Button>
            <Button type="submit" variant="primary" loading={open.isPending} disabled={stale}>
              <KeyRound aria-hidden className="size-4" />
              {t("raSubmit")}
            </Button>
          </div>
        </div>
      </form>
      {station.status !== "online" && <p className="mt-3 text-xs text-fg-muted">{t("raOffline")}</p>}
      {err && !(err instanceof ApiError && err.status === 401) && (
        <p role="alert" className="mt-3 text-sm text-bad">
          {err instanceof ApiError ? err.message : t("raFailed")}
        </p>
      )}
    </Container>
  );
}

function download(fileName: string, text: string) {
  const url = URL.createObjectURL(new Blob([text.endsWith("\n") ? text : `${text}\n`], { type: "text/plain" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function Issued({ result, name }: { result: StationSessionResult; name: string }) {
  const t = useT(stationsMessages);
  const certFile = `${name}-cert.pub`;
  const command = sshCommand(result.login, result.hostname, name);
  return (
    <Container title={t("raIssuedTitle")}>
      <div className="flex flex-col gap-4">
        <OneTimeSecret title={t("raResultTitle", { login: result.login, host: result.hostname, expires: formatDateTime(result.expires_at) })} secret={result.certificate}>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <Button size="sm" variant="primary" onClick={() => download(certFile, result.certificate)}>
              {t("raDownload", { file: certFile })}
            </Button>
            <span className="text-xs text-fg-muted">{t("raResultSaveNow")}</span>
          </div>
        </OneTimeSecret>
        <ol className="flex list-decimal flex-col gap-3 ps-5 text-sm text-fg">
          <li className="font-medium">{t("raStep1")}</li>
          <li>{t("raStep2", { file: certFile })}</li>
          <li>
            {result.known_hosts_line ? (
              <>
                {t("raStep3")}
                <Snippet text={result.known_hosts_line} label={t("raCopyKnownHosts")} />
              </>
            ) : (
              t("raStep3Unknown")
            )}
          </li>
          <li>
            {t("raStep4")}
            <Snippet text={command} label={t("raCopyCommand")} />
          </li>
        </ol>
      </div>
    </Container>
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
