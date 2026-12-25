import { useEffect, useMemo, useRef } from "react";
import { Link } from "react-router";
import { formatDateTime, useT } from "@openkaldera/app-sdk";
import { parseSid, SeriesChart, type StreamHealth } from "@openkaldera/sdk";
import { ageSeconds, Button, buttonClass, Pipeline, shortDuration, StatusGlyph } from "@openkaldera/ui";
import { hopWord } from "../matrix/StreamMatrix";
import { streamHealthMessages } from "../messages";
import { hopParts, type StreamFlag } from "../model";
import { SeverityBadge } from "../shared/flags";
import { HOP_KEY, kindName } from "../shared/labels";
import { RawWatermarks } from "./RawWatermarks";

/** One stream's path gateway → ingest → archive, the last hour (or a linked window) from the archive, and the raw watermarks behind it. */
export function StreamDetail({ stream, window: linked, flags, at, now, onClose }: { stream: StreamHealth; window?: { start: Date; end: Date } | null; flags: StreamFlag[]; at: number; now: number; onClose: () => void }) {
  const t = useT(streamHealthMessages);
  const heading = useRef<HTMLHeadingElement>(null);
  const parts = hopParts(stream, at);
  const code = parseSid(stream.sid)?.code;
  const from = linked?.start.getTime();
  const to = linked?.end.getTime();
  const window = useMemo(() => {
    if (from !== undefined && to !== undefined) return { start: new Date(from), end: new Date(to) };
    const end = new Date();
    return { start: new Date(end.getTime() - 3600_000), end };
  }, [stream.sid, from, to]);
  useEffect(() => heading.current?.focus(), [stream.sid]);
  return (
    <section aria-labelledby="stream-detail" className="rounded-xl border border-line bg-surface p-[var(--d-pad)]">
      <div className="mb-[var(--d-gap-s)] flex flex-wrap items-start justify-between gap-[var(--d-gap-s)]">
        <div>
          <h2 id="stream-detail" ref={heading} tabIndex={-1} className="type-heading font-mono text-fg focus-visible:outline-2 focus-visible:outline-accent">
            {t("detailTitle", { sid: stream.sid })}
          </h2>
          <p className="text-sm text-fg-muted">{stream.stops_at ? t("detailStops", { hop: t(HOP_KEY[stream.stops_at]).toLowerCase(), cause: stream.root_cause ?? "—" }) : t("detailFlows")}</p>
        </div>
        <div className="flex gap-2">
          {code && (
            <Link to={`/live?ch=${encodeURIComponent(code)}`} className={buttonClass("secondary", "sm")}>
              {t("detailLive")}
            </Link>
          )}
          <Button size="sm" onClick={onClose}>
            {t("detailClose")}
          </Button>
        </div>
      </div>
      <Pipeline
        label={t("detailPath", { sid: stream.sid })}
        columns={parts.map((p) => t(HOP_KEY[p.hop]))}
        nodes={parts.map((p, i) => ({ id: p.hop, column: i, label: t(HOP_KEY[p.hop]), sublabel: hopWord(t, p), status: p.status }))}
        links={parts.slice(0, -1).map((p, i) => ({ from: p.hop, to: parts[i + 1]!.hop, status: parts[i + 1]!.status === "stopped" ? "stopped" : p.status === "ok" ? "ok" : "unknown" }))}
      />
      <div className="mt-[var(--d-gap)]">
        <h3 className="mb-2 text-sm font-semibold text-fg">{t("qualityTitle")}</h3>
        {flags.length === 0 ? (
          <p className="flex items-center gap-2 text-sm text-fg-muted">
            <StatusGlyph status="ok" />
            {t("qualityNone")}
          </p>
        ) : (
          <ul className="flex flex-col gap-2">
            {flags.map((f) => (
              <li key={f.kind} className="flex flex-wrap items-center gap-x-[var(--d-gap-s)] gap-y-1 text-sm">
                <SeverityBadge severity={f.severity} />
                <span className="text-fg">{kindName(t, f.kind)}</span>
                <span className="text-xs text-fg-muted" title={formatDateTime(f.since)}>
                  {t("flagSince", { time: shortDuration(ageSeconds(f.since, now) ?? 0) })}
                </span>
                {f.detail && <span className="text-xs text-fg-muted">{f.detail}</span>}
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="mt-[var(--d-gap)]">
        <SeriesChart sid={stream.sid} start={window.start} end={window.end} label={linked ? t("chartWindow", { sid: stream.sid, from: formatDateTime(window.start), to: formatDateTime(window.end) }) : t("chartLabel", { sid: stream.sid })} height={200} />
      </div>
      <RawWatermarks sid={stream.sid} />
    </section>
  );
}
