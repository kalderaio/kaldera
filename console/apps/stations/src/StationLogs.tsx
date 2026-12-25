import { useState } from "react";
import { Timer } from "lucide-react";
import { useT } from "@openkaldera/app-sdk";
import { LogsView } from "@openkaldera/app-logs/view";
import { useSetLogRequest, type LogRequest, type StationRow } from "@openkaldera/sdk";
import { Button, ConfirmDialog, Field, Select, useNow } from "@openkaldera/ui";
import { countdown, FULL_LOG_DURATIONS, fullLogsLeft, type FullLogDuration } from "./model";
import { stationsMessages } from "./messages";

/** The Logs view filtered to one station, with a request for its full logs (for those who may ask the station). */
export function StationLogsPanel({ station, requestReason }: { station: StationRow; requestReason: string | undefined }) {
  return <LogsView station={station.station_id} actions={<FullLogs station={station} requestReason={requestReason} />} />;
}

function FullLogs({ station, requestReason }: { station: StationRow; requestReason: string | undefined }) {
  const t = useT(stationsMessages);
  const now = useNow(1000);
  const set = useSetLogRequest(station.station_id);
  const [open, setOpen] = useState(false);
  const left = fullLogsLeft(station.logs, now);

  if (left !== null && station.logs) {
    const level = t(`fullLogsLevelName_${station.logs.level}`);
    const time = countdown(left);
    return (
      <div className="flex items-center gap-2 rounded-lg border border-accent bg-accent-soft py-1 ps-2.5 pe-1 text-sm">
        <Timer aria-hidden className="size-4 text-accent" />
        <span role="timer" aria-label={t("fullLogsLeftLabel", { level, time })} className="flex items-baseline gap-1.5">
          <span className="font-medium text-fg">{t("fullLogsActive", { level })}</span>
          <span className="font-mono tabular-nums text-fg-muted">{t("fullLogsLeft", { time })}</span>
        </span>
        <Button size="sm" variant="ghost" loading={set.isPending} onClick={() => set.mutate(null)} disabled={!!requestReason} disabledReason={requestReason}>
          {t("fullLogsStop")}
        </Button>
      </div>
    );
  }
  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)} disabled={!!requestReason} disabledReason={requestReason}>
        <Timer aria-hidden className="size-4" />
        {t("fullLogsRequest")}
      </Button>
      {open && <RequestDialog station={station} onClose={() => setOpen(false)} />}
    </>
  );
}

function RequestDialog({ station, onClose }: { station: StationRow; onClose: () => void }) {
  const t = useT(stationsMessages);
  const set = useSetLogRequest(station.station_id);
  const [level, setLevel] = useState<LogRequest["level"]>("info");
  const [duration, setDuration] = useState<FullLogDuration>("15m");
  const confirm = () => {
    const ms = FULL_LOG_DURATIONS.find((d) => d.id === duration)!.ms;
    set.mutate({ level, until: new Date(Date.now() + ms).toISOString() }, { onSuccess: onClose });
  };
  return (
    <ConfirmDialog
      open
      tone="primary"
      title={t("fullLogsTitle", { station: station.station_id })}
      description={t("fullLogsBody")}
      confirmLabel={t("fullLogsConfirm")}
      busy={set.isPending}
      error={set.error ? t("fullLogsFailed", { error: set.error.message }) : null}
      onConfirm={confirm}
      onCancel={onClose}
    >
      <div className="flex flex-col gap-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t("fullLogsLevel")}>
            <Select
              value={level}
              onChange={(e) => setLevel(e.target.value as LogRequest["level"])}
              options={[
                { value: "info", label: t("fullLogsLevelInfo") },
                { value: "debug", label: t("fullLogsLevelDebug") },
              ]}
            />
          </Field>
          <Field label={t("fullLogsDuration")}>
            <Select
              value={duration}
              onChange={(e) => setDuration(e.target.value as FullLogDuration)}
              options={FULL_LOG_DURATIONS.map((d) => ({ value: d.id, label: t(`fullLogsDuration_${d.id}`) }))}
            />
          </Field>
        </div>
        <p className="text-xs text-fg-muted">{station.status === "online" ? t("fullLogsHint") : t("fullLogsOffline")}</p>
      </div>
    </ConfirmDialog>
  );
}
