import { useEffect, useState, type ReactNode } from "react";
import { clsx } from "clsx";
import { useSearchParams } from "react-router";
import { Check, Copy, Filter, FilterX, Link2, Search, X, type LucideIcon } from "lucide-react";
import { useLogContext, useLogLines, type LogLine } from "@openkaldera/sdk";
import { Button, CopyButton, IconButton, Loading } from "@openkaldera/ui";
import { contextAround, lineId, permalinkView } from "./analysis";
import { LevelBadge } from "./glyphs";
import { Highlight } from "./LineTable";
import { timeMs, viewParams, type View } from "./model";
import { levelLabel, lineTime, rowTime, useLogsT } from "./text";

const CONTEXT_N = 10;

function CopyAction({ text, label, icon: Icon }: { text: string; label: string; icon: LucideIcon }) {
  const t = useLogsT();
  const [state, setState] = useState<"" | "done" | "failed">("");
  useEffect(() => {
    if (!state) return;
    const id = setTimeout(() => setState(""), 2000);
    return () => clearTimeout(id);
  }, [state]);
  return (
    <>
      <Button
        size="sm"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(text);
            setState("done");
          } catch {
            setState("failed");
          }
        }}
      >
        {state === "done" ? <Check aria-hidden className="size-4" /> : <Icon aria-hidden className="size-4" />}
        {state === "done" ? t("copied") : label}
      </Button>
      <span role="status" className="sr-only">
        {state === "done" ? t("copied") : state === "failed" ? t("copyFailed") : ""}
      </span>
    </>
  );
}

export function copyText(l: LogLine): string {
  if (l.raw) return l.raw;
  return JSON.stringify({ time: l.time, level: l.level, service: l.service, ...(l.station ? { station: l.station } : {}), msg: l.message, ...(l.request_id ? { request_id: l.request_id } : {}), ...l.fields });
}

/** A line named by its lineId, when it is not among those loaded (a link to it, an older page). */
function useLineById(id: string, enabled: boolean): { line: LogLine | null; pending: boolean } {
  const [time = "", service = "", station = ""] = id.split("|");
  const t = timeMs(time);
  const ok = enabled && !Number.isNaN(t) && !!service;
  const q = useLogLines(
    ok ? { start: time, end: new Date(t + 1).toISOString(), services: [service], ...(station ? { stations: [station] } : {}) } : {},
    50,
    { enabled: ok },
  );
  return { line: q.lines.find((l) => lineId(l) === id) ?? null, pending: ok && q.isPending };
}

export function DetailBody({
  openId,
  loaded,
  view,
  set,
  fixedStation,
  onClose,
}: {
  openId: string;
  loaded: LogLine | null;
  view: View;
  set: (patch: Partial<View>, replace?: boolean) => void;
  fixedStation: boolean;
  onClose: () => void;
}) {
  const t = useLogsT();
  const fetched = useLineById(openId, !loaded);
  const line = loaded ?? fetched.line;
  if (!line)
    return (
      <div className="flex flex-col gap-[var(--d-gap-s)] p-[min(1rem,var(--d-pad))] text-sm text-fg-muted">
        {fetched.pending ? <Loading label={t("loading")} /> : <p>{t("lineMissing")}</p>}
        <div>
          <Button size="sm" onClick={onClose}>
            {t("close")}
          </Button>
        </div>
      </div>
    );
  return <LineDetail line={line} view={view} set={set} fixedStation={fixedStation} />;
}

function LongValue({ text }: { text: string }) {
  const t = useLogsT();
  const [all, setAll] = useState(false);
  if (text.length <= 240) return text;
  return (
    <>
      <span className={clsx("whitespace-pre-wrap", !all && "line-clamp-4")}>{text}</span>
      <button type="button" aria-expanded={all} onClick={() => setAll(!all)} className="mt-0.5 block font-sans text-link hover:underline">
        {all ? t("showLess") : t("showAll", { count: text.length })}
      </button>
    </>
  );
}

function Section({ title, children, actions }: { title: string; children: ReactNode; actions?: ReactNode }) {
  return (
    <section className="border-b border-line px-[min(1rem,var(--d-pad))] py-[min(0.75rem,var(--d-pad))]">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-fg-muted">{title}</h3>
        {actions}
      </div>
      {children}
    </section>
  );
}

function LineDetail({ line, view, set, fixedStation }: { line: LogLine; view: View; set: (patch: Partial<View>, replace?: boolean) => void; fixedStation: boolean }) {
  const t = useLogsT();
  const [params] = useSearchParams();
  const [showContext, setShowContext] = useState(false);
  const fields = Object.entries(line.fields).sort(([a], [b]) => a.localeCompare(b));
  const permalink = `${window.location.origin}${window.location.pathname}?${viewParams(permalinkView(view, line), params)}`;
  const filterTo = (patch: Partial<View>) => set({ ...patch, line: lineId(line) });

  const props: { k: string; v: string; filter?: () => void; exclude?: () => void }[] = [
    { k: "time", v: line.time },
    { k: "level", v: levelLabel(t, line.level) },
    {
      k: "service",
      v: line.service,
      filter: () => filterTo({ services: [line.service], notServices: view.notServices.filter((s) => s !== line.service) }),
      exclude: () => set({ notServices: [...new Set([...view.notServices, line.service])].sort(), services: view.services.filter((s) => s !== line.service), line: "" }),
    },
    ...(line.station
      ? [
          {
            k: "station",
            v: line.station,
            ...(fixedStation
              ? {}
              : {
                  filter: () => filterTo({ stations: [line.station!], notStations: view.notStations.filter((s) => s !== line.station) }),
                  exclude: () => set({ notStations: [...new Set([...view.notStations, line.station!])].sort(), stations: view.stations.filter((s) => s !== line.station), line: "" }),
                }),
          },
        ]
      : []),
    ...(line.request_id ? [{ k: "request_id", v: line.request_id, filter: () => filterTo({ requestId: line.request_id }) }] : []),
  ];

  return (
    <div className="flex flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-[min(1rem,var(--d-pad))] py-[min(0.75rem,var(--d-pad))]">
        <LevelBadge level={line.level} label={levelLabel(t, line.level)} />
        <time dateTime={line.time} className="font-mono text-xs tabular-nums text-fg-muted">
          {lineTime(line.time)}
        </time>
        <span className="truncate font-mono text-xs text-fg">
          {line.station && <span className="me-1.5 font-semibold">{line.station}</span>}
          {line.service}
        </span>
      </div>

      <Section title={t("message")} actions={<CopyButton text={line.message || line.raw} label={t("copyMessage")} variant="ghost" />}>
        <p className="whitespace-pre-wrap break-words font-mono text-sm text-fg">
          <Highlight text={line.message || line.raw} q={view.q} />
        </p>
      </Section>

      <Section title={t("fields")}>
        <dl className="grid auto-rows-[minmax(2rem,auto)] grid-cols-[max-content_minmax(0,1fr)_auto] items-center gap-x-[var(--d-gap-s)] text-xs">
          {props.map((p) => (
            <div key={p.k} className="contents">
              <dt className="font-mono text-fg-muted">{p.k}</dt>
              <dd className="font-mono text-fg [overflow-wrap:anywhere]">{p.v}</dd>
              <dd className="flex justify-end">
                {p.filter && <IconButton icon={Filter} label={t("filterTo", { name: p.k, value: p.v })} onClick={p.filter} />}
                {p.exclude && <IconButton icon={FilterX} label={t("excludeValue", { name: p.k, value: p.v })} onClick={p.exclude} />}
              </dd>
            </div>
          ))}
          {fields.map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="font-mono text-fg-muted">{k}</dt>
              <dd className="font-mono text-fg [overflow-wrap:anywhere]">
                <LongValue text={v} />
              </dd>
              <dd className="flex justify-end">
                {v.length <= 200 && <IconButton icon={Search} label={t("searchValue", { name: k, value: v })} onClick={() => set({ q: v })} />}
              </dd>
            </div>
          ))}
        </dl>
      </Section>

      {line.raw && (
        <Section title={t("raw")}>
          <pre className="overflow-x-auto whitespace-pre-wrap break-words rounded-md border border-line bg-surface-2 p-2 font-mono text-xs text-fg">{line.raw}</pre>
        </Section>
      )}

      <Section title={t("surrounding")}>
        {showContext ? (
          <ContextLines line={line} onShowInTable={() => set({ ...permalinkView(view, line, 60_000), ...CLEAR_BUT_SOURCE(line, fixedStation) })} />
        ) : (
          <Button size="sm" onClick={() => setShowContext(true)}>
            {t("showSurrounding")}
          </Button>
        )}
      </Section>

      <div className="flex flex-wrap gap-2 px-[min(1rem,var(--d-pad))] py-[min(0.75rem,var(--d-pad))]">
        <CopyAction text={copyText(line)} label={t("copyLineShort")} icon={Copy} />
        <CopyAction text={permalink} label={t("copyLinkShort")} icon={Link2} />
      </div>
    </div>
  );
}

const CLEAR_BUT_SOURCE = (l: LogLine, fixedStation: boolean): Partial<View> => ({
  services: [l.service],
  notServices: [],
  ...(fixedStation ? {} : { stations: l.station ? [l.station] : [], notStations: [] }),
  levels: [],
  q: "",
  requestId: "",
});

function ContextLines({ line, onShowInTable }: { line: LogLine; onShowInTable: () => void }) {
  const t = useLogsT();
  const ctx = useLogContext(line, CONTEXT_N);
  if (ctx.isPending) return <Loading label={t("loading")} />;
  if (ctx.error) return <p className="text-xs text-bad">{t("contextFailed")}</p>;
  const { before, after } = contextAround(line, ctx.before, ctx.after, CONTEXT_N);
  const row = (l: LogLine, anchor: boolean) => (
    <li
      key={`${lineId(l)}|${l.message}`}
      aria-current={anchor || undefined}
      className={clsx("grid grid-cols-[max-content_minmax(0,1fr)] gap-2 border-s-2 px-2 py-0.5 font-mono text-xs", anchor ? "border-s-accent bg-accent-soft" : l.level === "error" ? "border-s-bad" : l.level === "warn" ? "border-s-warn" : "border-s-transparent")}
    >
      <time dateTime={l.time} className="tabular-nums text-fg-muted">
        {rowTime(l.time, false)}
      </time>
      <span className={clsx("break-words", anchor ? "font-semibold text-fg" : "text-fg")}>{l.message || l.raw}</span>
    </li>
  );
  return (
    <div className="flex flex-col gap-2">
      <p className="text-xs text-fg-muted">{t("surroundingHint", { source: line.station ? `${line.station} ${line.service}` : line.service, before: before.length, after: after.length })}</p>
      <ol aria-label={t("surrounding")} className="flex flex-col rounded-md border border-line">
        {before.map((l) => row(l, false))}
        {row(line, true)}
        {after.map((l) => row(l, false))}
      </ol>
      <div>
        <Button size="sm" variant="ghost" onClick={onShowInTable}>
          {t("showInTable")}
        </Button>
      </div>
    </div>
  );
}

export function DetailHeader({ onClose, titleId }: { onClose: () => void; titleId?: string }) {
  const t = useLogsT();
  return (
    <div className="flex items-center justify-between gap-2 border-b border-line bg-surface-2 px-[min(1rem,var(--d-pad))] py-1.5">
      <h2 id={titleId} className="text-sm font-semibold text-fg">
        {t("lineDetail")}
      </h2>
      <IconButton icon={X} label={t("close")} onClick={onClose} aria-keyshortcuts="Escape" />
    </div>
  );
}
