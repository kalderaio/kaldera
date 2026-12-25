import { useMemo, useState } from "react";
import { Download } from "lucide-react";
import { formatBytes, formatDateTime, useShell, useT } from "@openkaldera/app-sdk";
import { downloadSegment, useSegmentCompleteness, useSegments, useStreams, type Segment, type StreamInfo } from "@openkaldera/sdk";
import { Button, Container, ErrorState, Loading, StatusGlyph, Table, TableFooter, Td, Th, shortDuration } from "@openkaldera/ui";
import { stationsMessages } from "./messages";
import { HOUR_MS, hourCells, hourWindow, missingRuns } from "./model";

const WINDOWS = [24, 168] as const;
type Window = (typeof WINDOWS)[number];
const utcTime = (ms: number) => formatDateTime(ms, { hour: "2-digit", minute: "2-digit", timeZone: "UTC", hourCycle: "h23" });
const utcDay = (ms: number) => formatDateTime(ms, { day: "numeric", month: "short", timeZone: "UTC" });

/** The station's segment streams, such as hourly GNSS RINEX: which hours arrived, and the files. */
export function SegmentFiles({ station }: { station: string }) {
  const streams = useStreams();
  const files = (streams.data ?? []).filter((s) => s.kind === "file" && s.station === station);
  if (files.length === 0) return null;
  return (
    <div className="mt-6 flex flex-col gap-6">
      {files.map((s) => (
        <SegmentStream key={s.sid} stream={s} />
      ))}
    </div>
  );
}

function SegmentStream({ stream }: { stream: StreamInfo }) {
  const t = useT(stationsMessages);
  const [hours, setHours] = useState<Window>(24);
  // The window is the last complete hours, fixed when chosen (a file arrives after its hour ends).
  const [now] = useState(() => Date.now());
  const win = useMemo(() => hourWindow(now, hours), [now, hours]);
  const completeness = useSegmentCompleteness(stream.sid, win.from, win.to);
  const list = useSegments(stream.sid, win.from, win.to);
  const cells = useMemo(() => hourCells(win.from, win.to, completeness.data?.missing ?? []), [win, completeness.data]);
  const runs = missingRuns(cells);
  const present = cells.filter((c) => c.present).length;
  const name = stream.sensor || stream.sid;

  return (
    <Container
      title={t("filesTitle", { name })}
      description={t("filesDescription", { sid: stream.sid })}
      actions={
        <div role="group" aria-label={t("filesWindow")} className="flex gap-1">
          {WINDOWS.map((w) => (
            <Button key={w} size="sm" variant={hours === w ? "primary" : "secondary"} aria-pressed={hours === w} onClick={() => setHours(w)}>
              {w === 24 ? t("files24h") : t("files7d")}
            </Button>
          ))}
        </div>
      }
    >
      {completeness.isPending ? (
        <Loading label={t("filesTitle", { name })} />
      ) : completeness.isError ? (
        <ErrorState error={completeness.error} onRetry={() => completeness.refetch()} />
      ) : (
        <>
          <p className="mb-2 flex flex-wrap items-center gap-2 text-sm">
            <StatusGlyph status={runs.length === 0 ? "ok" : present === 0 ? "stopped" : "late"} />
            <span className="font-medium text-fg">{t("filesPresent", { present, expected: cells.length })}</span>
            {runs[0] && (
              <span className="text-fg-muted">
                {t("filesLongestGap", {
                  from: `${utcDay(runs[0].start)} ${utcTime(runs[0].start)}`,
                  to: utcDay(runs[0].end) === utcDay(runs[0].start) ? utcTime(runs[0].end) : `${utcDay(runs[0].end)} ${utcTime(runs[0].end)}`,
                  hours: runs[0].hours,
                })}
              </span>
            )}
          </p>
          <HourStrip cells={cells} />
        </>
      )}
      <div className="mt-4">
        <FileList segments={list.data ?? []} pending={list.isPending} error={list.isError ? list.error : null} onRetry={() => list.refetch()} />
      </div>
    </Container>
  );
}

/** One cell per hour, oldest on the left; a received hour is filled, a missing one is a crossed outline. */
function HourStrip({ cells }: { cells: { start: number; present: boolean }[] }) {
  const t = useT(stationsMessages);
  const ticks = cells.filter((c, i) => i === 0 || i === cells.length - 1 || new Date(c.start).getUTCHours() === 0);
  return (
    <div>
      <ol aria-label={t("filesStrip")} className="grid gap-px" style={{ gridTemplateColumns: `repeat(${cells.length}, minmax(0, 1fr))` }}>
        {cells.map((c) => {
          const label = t(c.present ? "filesHourPresent" : "filesHourMissing", { day: utcDay(c.start), from: utcTime(c.start), to: utcTime(c.start + HOUR_MS) });
          return (
            <li key={c.start} title={label} className={`relative h-6 rounded-sm ${c.present ? "bg-ok" : "border border-bad bg-bad-soft"}`}>
              <span className="sr-only">{label}</span>
              {!c.present && cells.length <= 48 && (
                <svg aria-hidden viewBox="0 0 10 10" preserveAspectRatio="none" className="absolute inset-0 size-full">
                  <path d="M2 2 L8 8 M8 2 L2 8" stroke="var(--c-bad)" strokeWidth={1.2} vectorEffect="non-scaling-stroke" />
                </svg>
              )}
            </li>
          );
        })}
      </ol>
      <div aria-hidden className="relative mt-1 h-4 text-xs text-fg-muted">
        {ticks.map((c) => {
          const i = cells.indexOf(c);
          const left = (100 * i) / cells.length;
          return (
            <span key={c.start} className="absolute whitespace-nowrap" style={i === cells.length - 1 ? { right: 0 } : { left: `${left}%` }}>
              {new Date(c.start).getUTCHours() === 0 || i === 0 ? `${utcDay(c.start)} ${utcTime(c.start)}` : utcTime(c.start)}
            </span>
          );
        })}
      </div>
      <p className="mt-1 text-xs text-fg-muted">{t("filesUtc")}</p>
    </div>
  );
}

function FileList({ segments, pending, error, onRetry }: { segments: Segment[]; pending: boolean; error: Error | null; onRetry: () => void }) {
  const t = useT(stationsMessages);
  const { notify } = useShell();
  const [busy, setBusy] = useState<string | null>(null);
  if (pending) return <Loading label={t("filesList")} />;
  if (error) return <ErrorState error={error} onRetry={onRetry} />;
  if (segments.length === 0) return <p className="text-sm text-fg-muted">{t("filesNone")}</p>;
  const rows = [...segments].sort((a, b) => b.start.localeCompare(a.start));
  const download = async (s: Segment) => {
    setBusy(s.sha256);
    try {
      await downloadSegment(s);
    } catch (e) {
      notify({ type: "error", header: t("filesDownloadFailed"), content: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(null);
    }
  };
  return (
    <>
      <Table label={t("filesList")}>
        <thead>
          <tr>
            <Th>{t("filesHour")}</Th>
            <Th>{t("filesFormat")}</Th>
            <Th align="right">{t("filesSize")}</Th>
            <Th>{t("filesReceived")}</Th>
            <Th>{t("filesHash")}</Th>
            <Th>
              <span className="sr-only">{t("filesDownload")}</span>
            </Th>
          </tr>
        </thead>
        <tbody>
          {rows.map((s) => {
            const start = Date.parse(s.start);
            const end = Date.parse(s.end);
            const lag = s.received_at ? (Date.parse(s.received_at) - end) / 1000 : null;
            return (
              <tr key={s.sha256}>
                <Td className="whitespace-nowrap">
                  {utcDay(start)} {utcTime(start)}–{utcTime(end)}
                </Td>
                <Td mono>{s.format}</Td>
                <Td align="right" className="tabular-nums">
                  {formatBytes(s.size)}
                </Td>
                <Td className="whitespace-nowrap text-fg-muted">
                  <span title={s.received_at ? formatDateTime(s.received_at) : undefined}>{lag === null ? "—" : lag >= 0 ? t("filesAfterHour", { time: shortDuration(lag) }) : t("filesBeforeEnd")}</span>
                </Td>
                <Td mono className="text-fg-muted">
                  <span title={s.sha256}>{s.sha256.slice(0, 12)}…</span>
                </Td>
                <Td>
                  <Button size="sm" onClick={() => download(s)} disabled={busy === s.sha256} aria-label={t("filesDownloadOne", { hour: `${utcDay(start)} ${utcTime(start)}` })}>
                    <Download aria-hidden className="size-4" />
                    {t("filesDownload")}
                  </Button>
                </Td>
              </tr>
            );
          })}
        </tbody>
      </Table>
      <TableFooter shown={rows.length} total={rows.length} noun={t("filesNoun")} />
    </>
  );
}
