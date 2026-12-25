import { useState } from "react";
import { Link, useParams } from "react-router";
import { Pause, Play, Plus, Square } from "lucide-react";
import { resourceName, usePermissions, usePlatformPermissions, isActiveRollout, useRollout, useRolloutAction, useRollouts, type Rollout } from "@openkaldera/sdk";
import { Badge, Button, ConfirmDialog, Container, ErrorState, Flashbar, Loading, PageHeader, Verdict, type Tone } from "@openkaldera/ui";
import { progressOf, rolloutKey, rolloutSubject, rolloutStatus, rolloutVerdict, verdictKey } from "../model";
import { fmt, useUpdatesT } from "../text";
import { RingBoard } from "./RingBoard";
import { StartRolloutDialog } from "./StartRolloutDialog";


export function RolloutsPage() {
  const t = useUpdatesT();
  const create = usePlatformPermissions(["fleet.rollouts.create"]);
  const q = useRollouts();
  const [starting, setStarting] = useState(false);
  const active = q.data?.find(isActiveRollout);
  return (
    <>
      <PageHeader
        title={t("rolloutsTitle")}
        description={t("rolloutsDescription")}
        actions={
          q.data ? (
            <Button
              variant="primary"
              onClick={() => setStarting(true)}
              disabled={!!active || !create.can("fleet.rollouts.create")}
              disabledReason={active ? t("startBlocked") : create.reason("fleet.rollouts.create")}
            >
              <Plus aria-hidden className="size-4" />
              {t("startRollout")}
            </Button>
          ) : undefined
        }
      />
      {q.isPending ? (
        <Loading />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : (
        <div className="flex flex-col gap-6">
          <Landing rollouts={q.data} />
          <History rollouts={q.data.filter((r) => r !== active)} />
        </div>
      )}
      {starting && <StartRolloutDialog onClose={() => setStarting(false)} />}
    </>
  );
}

function Landing({ rollouts }: { rollouts: Rollout[] }) {
  const t = useUpdatesT();
  const v = rolloutVerdict(rollouts);
  if (v.kind === "none" || v.kind === "idle") {
    const last = v.kind === "idle" ? v.last : null;
    return (
      <Verdict
        status={rolloutStatus(v.kind)}
        detail={v.kind === "none" ? t("verdictNoneDetail") : last ? t("verdictIdleDetail", { version: rolloutSubject(last), when: fmt.ago(last.updated_at ?? last.created_at ?? "") }) : t("verdictIdleNeverDetail")}
      >
        {t(verdictKey(v))}
      </Verdict>
    );
  }
  return <ActiveRollout rollout={v.rollout} />;
}

/** The headline, its controls, the halt reason and the rings of one rollout. */
function ActiveRollout({ rollout: r }: { rollout: Rollout }) {
  const t = useUpdatesT();
  const perms = usePermissions(r.name || resourceName("rollout", r.id), ["fleet.rollouts.update"]);
  const p = progressOf(r);
  const action = useRolloutAction();
  const [aborting, setAborting] = useState(false);
  const live = isActiveRollout(r);
  const controls =
    perms.can("fleet.rollouts.update") && live ? (
      <div className="flex flex-wrap gap-2">
        {r.state === "running" && (
          <Button onClick={() => action.mutate({ id: r.id, action: "pause" })} loading={action.isPending && action.variables?.action === "pause"}>
            <Pause aria-hidden className="size-4" />
            {t("pause")}
          </Button>
        )}
        {(r.state === "paused" || r.state === "halted") && (
          <Button variant="primary" onClick={() => action.mutate({ id: r.id, action: "resume" })} loading={action.isPending && action.variables?.action === "resume"}>
            <Play aria-hidden className="size-4" />
            {t("resume")}
          </Button>
        )}
        <Button variant="danger" onClick={() => setAborting(true)}>
          <Square aria-hidden className="size-4" />
          {t("abort")}
        </Button>
      </div>
    ) : undefined;
  return (
    <div className="flex flex-col gap-4">
      <Verdict status={rolloutStatus(r.state)} detail={t("verdictRings", { ringsPassed: p.ringsPassed, rings: p.rings })} actions={controls}>
        {t(rolloutKey(r), { version: rolloutSubject(r), passed: p.passed, total: p.total })}
      </Verdict>
      {action.isError && !aborting && (
        <Flashbar tone="bad" title={t("actionFailed")}>
          {action.error.message}
        </Flashbar>
      )}
      {r.state === "halted" && (
        <Flashbar tone="bad" title={t("haltedTitle")}>
          {r.halt_reason || t("haltedNoReason")}
        </Flashbar>
      )}
      {r.state === "paused" && <Flashbar tone="warn" title={t("pausedNote")} />}
      <RingBoard rollout={r} />
      <p className="type-caption text-fg-muted">
        {t("rolloutSettings", { soak: r.soak_minutes, timeout: r.timeout_minutes, when: r.created_at ? fmt.dateTime(r.created_at) : "—", who: r.created_by || "—" })}
      </p>
      {aborting && (
        <ConfirmDialog
          open
          title={t("abortTitle", { version: rolloutSubject(r) })}
          description={t("abortBody", { version: rolloutSubject(r) })}
          confirmLabel={t("abortConfirm")}
          busy={action.isPending}
          error={action.error}
          onCancel={() => setAborting(false)}
          onConfirm={() => action.mutate({ id: r.id, action: "abort" }, { onSuccess: () => setAborting(false) })}
        />
      )}
    </div>
  );
}

const STATE_TONE: Record<Rollout["state"], Tone> = { running: "info", paused: "warn", halted: "bad", completed: "ok", aborted: "neutral" };

function History({ rollouts }: { rollouts: Rollout[] }) {
  const t = useUpdatesT();
  if (rollouts.length === 0) return null;
  return (
    <Container title={t("historyTitle")} flush>
      <ul aria-label={t("historyLabel")} className="divide-y divide-line">
        {rollouts.map((r) => {
          const p = progressOf(r);
          return (
            <li key={r.id}>
              <Link to={`rollouts/${encodeURIComponent(r.id)}`} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 px-5 py-3 hover:bg-surface-2 sm:grid-cols-[12rem_7rem_minmax(6rem,12rem)_minmax(0,1fr)]">
                <span className="truncate font-mono text-sm font-medium text-fg">{rolloutSubject(r)}</span>
                <span>
                  <Badge tone={STATE_TONE[r.state]}>{t(`state_${r.state}`)}</Badge>
                </span>
                <span className="flex items-center gap-2">
                  <span aria-hidden className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-2">
                    <span className="block h-full rounded-full bg-ok" style={{ width: `${p.total ? (100 * p.passed) / p.total : 0}%` }} />
                  </span>
                  <span className="type-caption tabular-nums text-fg-muted">{t("historyProgress", { passed: p.passed, total: p.total })}</span>
                </span>
                <span className="type-caption truncate text-fg-muted sm:text-end">{t("historyWhen", { when: r.created_at ? fmt.dateTime(r.created_at) : "—", who: r.created_by || "—" })}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </Container>
  );
}

export function RolloutPage() {
  const t = useUpdatesT();
  const { id = "" } = useParams();
  const q = useRollout(id);
  return (
    <>
      <PageHeader
        title={q.data ? t("rolloutTitle", { version: rolloutSubject(q.data) }) : t("navRollouts")}
      />
      {q.isPending ? <Loading /> : q.isError ? <ErrorState error={q.error} onRetry={() => q.refetch()} /> : <ActiveRollout rollout={q.data} />}
    </>
  );
}
