import { useMemo, useState, type FormEvent } from "react";
import { Link } from "react-router";
import { Ban, Film, Pin, PinOff, Plus, Settings2 } from "lucide-react";
import { formatRelative } from "@openkaldera/i18n";
import { useNotify } from "@openkaldera/app-sdk";
import { useMediaStreams, usePlatformPermissions, type MediaStream } from "@openkaldera/sdk";
import { Badge, Button, buttonClass, Checkbox, Container, Dialog, EmptyState, ErrorState, Field, FieldError, IconButton, Input, ListFilter, Loading, Pager, SegmentedControl, Select, StatusGlyph, textMatches, useNow, usePaged } from "@openkaldera/ui";
import { cameraAtHref } from "../links";
import { useAppPath } from "../shared/ViewSwitch";
import { fmt } from "../text";
import { cameraName, fromLocalInput, toLocalInput } from "../model";
import { useBuffers, useCancelClip, useClips, useKeepClip, useRequestClip, type Clip } from "./api";
import { Axis, Band } from "./Band";
import { useRecT } from "./messages";
import { CLIP_TONE, bandWindow, bufferRows, clipGroup, clipReason, clipWindowError, hasFiles, isActive, who, type BufferRow, type ClipGroup } from "./model";

export const REQUEST = "live.recordings.request";
export const MANAGE = "live.recordings.manage";

type Draft = { sid: string; from: string; to: string; keep: boolean; note: string };

/** What every station's rolling buffer holds, and the clips asked of it. */
export function RecordingsPage() {
  const t = useRecT();
  const buffers = useBuffers();
  const clips = useClips();
  const streams = useMediaStreams();
  const perms = usePlatformPermissions([REQUEST, MANAGE]);
  const canRequest = perms.can(REQUEST);
  const canManage = perms.can(MANAGE);
  const now = useNow(30_000);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [camera, setCamera] = useState<string | null>(null);
  const names = useMemo(() => new Map((streams.data ?? []).map((s) => [s.sid, s])), [streams.data]);
  const nameOf = (sid: string) => {
    const s = names.get(sid);
    return s ? cameraName(s) : sid.replace(/^FDSN:/, "");
  };
  const rows = useMemo(() => bufferRows(buffers.data?.stations ?? []), [buffers.data]);
  const win = useMemo(() => bandWindow(rows, now), [rows, now]);
  const all = clips.data ?? [];
  const open = (sid: string, w?: { from: number; to: number }) => {
    const to = w?.to ?? now - 60_000;
    const from = w?.from ?? to - 10 * 60_000;
    setDraft({ sid, from: toLocalInput(new Date(from).toISOString()), to: toLocalInput(new Date(to).toISOString()), keep: false, note: "" });
  };
  return (
    <div className="flex flex-col gap-[var(--d-gap-s)] p-[min(0.75rem,var(--d-pad))]">
      <header className="flex flex-wrap items-center gap-x-[var(--d-gap-s)] gap-y-2 border-b border-line pb-2">
        <h1 className="text-lg font-semibold text-fg">{t("recTitle")}</h1>
        <p className="text-xs text-fg-muted">{t("recDescription")}</p>
        <div className="ms-auto flex flex-wrap items-center gap-2">
          <Link to="../retention" relative="path" className={buttonClass("secondary", "sm")}>
            <Settings2 aria-hidden className="size-4" />
            {t("retentionLink")}
          </Link>
          {canRequest && rows.length > 0 && (
            <Button size="sm" variant="primary" onClick={() => open(camera ?? rows[0]!.sid)}>
              <Plus aria-hidden className="size-4" />
              {t("requestClip")}
            </Button>
          )}
        </div>
      </header>
      {buffers.isPending ? (
        <Loading />
      ) : buffers.isError ? (
        <ErrorState error={buffers.error} onRetry={() => buffers.refetch()} />
      ) : rows.length === 0 ? (
        <EmptyState icon={Film} title={t("buffersEmpty")} description={t("buffersEmptyHint")} />
      ) : (
        <Container title={t("buffersTitle")} description={canRequest ? t("buffersHintRequest") : t("buffersHint")} flush>
          <BufferList rows={rows} clips={all} win={win} now={now} nameOf={nameOf} selected={camera} onSelect={setCamera} onPick={canRequest ? open : undefined} />
        </Container>
      )}
      <ClipTable clips={all} pending={clips.isPending} error={clips.isError ? clips.error : null} retry={() => clips.refetch()} nameOf={nameOf} streams={names} camera={camera} clearCamera={() => setCamera(null)} canRequest={canRequest} canManage={canManage} now={now} />
      {draft && <RequestDialog draft={draft} rows={rows} nameOf={nameOf} canKeep={canManage} now={now} onClose={() => setDraft(null)} />}
    </div>
  );
}

function BufferList({
  rows,
  clips,
  win,
  now,
  nameOf,
  selected,
  onSelect,
  onPick,
}: {
  rows: BufferRow[];
  clips: Clip[];
  win: { from: number; to: number };
  now: number;
  nameOf: (sid: string) => string;
  selected: string | null;
  onSelect: (sid: string | null) => void;
  onPick?: (sid: string, w: { from: number; to: number }) => void;
}) {
  const t = useRecT();
  const [query, setQuery] = useState("");
  const { rows: shown, pager } = usePaged(rows.filter((r) => textMatches(query, `${nameOf(r.sid)} ${r.station_id}`)), query);
  const grid = "grid gap-x-4 gap-y-1 px-[var(--d-pad)] md:grid-cols-[minmax(14rem,18rem)_minmax(0,1fr)]";
  return (
    <div>
      <div className={`${grid} border-b border-line py-1.5`}>
        <span className="flex items-center gap-2 text-xs font-medium text-fg-muted">
          {t("colCamera")}
          <ListFilter count={rows.length} value={query} onChange={setQuery} className="min-w-0 flex-1" />
        </span>
        <Axis from={win.from} to={win.to} />
      </div>
      <ul>
        {shown.map((r) => {
          const name = nameOf(r.sid);
          const mine = clips.filter((c) => c.sid === r.sid && Date.parse(c.to) > win.from);
          const on = selected === r.sid;
          return (
            <li key={r.sid} className={`${grid} items-center border-b border-line py-2 last:border-0 ${on ? "bg-accent/5" : ""}`}>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <StatusGlyph status={!r.online ? "stopped" : r.state === "failed" ? "late" : r.state === "recording" ? "ok" : "unknown"} size={10} />
                  <button type="button" aria-pressed={on} onClick={() => onSelect(on ? null : r.sid)} className="truncate text-start text-sm font-medium text-fg hover:underline">
                    {name}
                  </button>
                  <Badge tone={r.source === "nvr" ? "info" : "neutral"}>{t(r.source === "nvr" ? "sourceNvr" : "sourceAgent")}</Badge>
                </div>
                <p className="ps-[18px] text-xs text-fg-muted">
                  {r.station_id} · {r.online ? t("online") : t("offlineSince", { time: r.last_seen ? formatRelative(r.last_seen, now) : "–" })} · {t(`state_${r.state}`)}
                </p>
                <p className="ps-[18px] text-xs tabular-nums text-fg-muted">
                  {fmt.bytes(r.bytes)} · {t("files", { count: r.files })}
                  {r.oldest && <> · {t("since", { time: fmt.dateTime(r.oldest) })}</>}
                </p>
                {r.detail && <p className={`ps-[18px] text-xs ${r.state === "failed" ? "text-bad" : "text-fg-muted"}`}>{r.detail}</p>}
              </div>
              <Band
                spans={r.spans}
                clips={mine}
                from={win.from}
                to={win.to}
                label={(pct, gaps) => t("bandLabel", { camera: name, pct, gaps, clips: mine.length })}
                onPick={onPick ? (w) => onPick(r.sid, w) : undefined}
              />
            </li>
          );
        })}
      </ul>
      {rows.length > 25 && <Pager {...pager} noun={t("colCamera").toLowerCase()} />}
      <Legend />
    </div>
  );
}

function Legend() {
  const t = useRecT();
  const item = (cls: string, label: string, style?: React.CSSProperties) => (
    <span className="inline-flex items-center gap-1.5">
      <span aria-hidden className={`inline-block h-3 w-5 rounded-[2px] ${cls}`} style={style} />
      {label}
    </span>
  );
  return (
    <p className="flex flex-wrap gap-x-4 gap-y-1 border-t border-line px-[var(--d-pad)] py-2 text-xs text-fg-muted">
      {item("bg-accent/75", t("legendRecorded"))}
      {item("border border-line bg-surface-2", t("legendGap"), { backgroundImage: "repeating-linear-gradient(135deg, transparent 0 3px, var(--c-line) 3px 4px)" })}
      {item("bg-info", t("legendClipActive"))}
      {item("bg-ok", t("legendClipDone"))}
      {item("bg-bad", t("legendClipFailed"))}
    </p>
  );
}

const GROUPS: ClipGroup[] = ["all", "active", "finished", "problems"];

function ClipTable({
  clips,
  pending,
  error,
  retry,
  nameOf,
  streams,
  camera,
  clearCamera,
  canRequest,
  canManage,
  now,
}: {
  clips: Clip[];
  pending: boolean;
  error: Error | null;
  retry: () => void;
  nameOf: (sid: string) => string;
  streams: Map<string, MediaStream>;
  camera: string | null;
  clearCamera: () => void;
  canRequest: boolean;
  canManage: boolean;
  now: number;
}) {
  const t = useRecT();
  const notify = useNotify();
  const path = useAppPath();
  const cancel = useCancelClip();
  const keep = useKeepClip();
  const [group, setGroup] = useState<ClipGroup>("all");
  const shown = clips.filter((c) => (!camera || c.sid === camera) && (group === "all" || clipGroup(c.state) === group));
  const count = (g: ClipGroup) => clips.filter((c) => (!camera || c.sid === camera) && (g === "all" || clipGroup(c.state) === g)).length;
  const cell = "px-3 py-2 align-top";
  return (
    <Container
      title={t("clipsTitle")}
      description={t("clipsHint")}
      flush
      actions={
        <>
          {camera && (
            <Button size="sm" variant="ghost" onClick={clearCamera}>
              {t("onlyCamera", { camera: nameOf(camera) })}
            </Button>
          )}
          <SegmentedControl label={t("clipFilter")} value={group} onChange={setGroup} options={GROUPS.map((g) => ({ value: g, label: t(`group_${g}`), count: count(g) }))} />
        </>
      }
    >
      {pending ? (
        <Loading />
      ) : error ? (
        <ErrorState error={error} onRetry={retry} />
      ) : shown.length === 0 ? (
        <p className="px-[var(--d-pad)] py-4 text-sm text-fg-muted">{t("clipsEmpty")}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[56rem] text-sm">
            <caption className="sr-only">{t("clipsTitle")}</caption>
            <thead className="text-xs text-fg-muted">
              <tr className="border-b border-line">
                {(["colCamera", "colWindow", "colReason", "colState", "colRequested", "colKeep", "colActions"] as const).map((k, i) => (
                  <th key={k} scope="col" className={`py-2 text-start font-medium ${i === 0 ? "ps-4 pe-3" : "px-3"}`}>
                    {k === "colActions" ? <span className="sr-only">{t(k)}</span> : t(k)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {shown.map((c) => {
                const name = nameOf(c.sid);
                const mins = Math.round((Date.parse(c.to) - Date.parse(c.from)) / 60_000);
                return (
                  <tr key={c.id} className="border-b border-line last:border-0">
                    <td className={`${cell} ps-4`}>
                      <span className="font-medium text-fg">{name}</span>
                      <p className="text-xs text-fg-muted">{c.station_id}</p>
                    </td>
                    <td className={`${cell} tabular-nums`}>
                      {fmt.dateTime(c.from)}
                      <p className="text-xs text-fg-muted">{t("minutes", { count: mins })}</p>
                    </td>
                    <td className={cell}>
                      <Badge tone={c.reason === "manual" ? "neutral" : c.reason === "event" ? "info" : "warn"}>{t(`reason_${c.reason}`)}</Badge>
                      {(c.title || c.ref) && <p className="max-w-64 truncate text-xs text-fg-muted">{c.title || c.ref}</p>}
                    </td>
                    <td className={cell}>
                      <Badge tone={CLIP_TONE[c.state]}>{t(`clip_${c.state}`)}</Badge>
                      <Progress c={c} />
                      <ClipWhy c={c} />
                    </td>
                    <td className={`${cell} text-xs text-fg-muted`}>
                      <span className="text-sm text-fg">{who(c.requested_by) || "–"}</span>
                      <p title={fmt.dateTime(c.requested_at)}>{formatRelative(c.requested_at, now)}</p>
                    </td>
                    <td className={cell}>
                      {canManage ? (
                        <IconButton
                          size="sm"
                          variant="ghost"
                          icon={c.keep ? Pin : PinOff}
                          aria-pressed={c.keep}
                          label={t("keepToggle", { camera: name, time: fmt.dateTime(c.from) })}
                          disabled={keep.isPending}
                          onClick={() => keep.mutate({ id: c.id, keep: !c.keep }, { onError: (e) => notify({ type: "error", header: t("keepFailed"), content: e.message }) })}
                        />
                      ) : (
                        <span className="text-xs text-fg-muted">{c.keep ? t("kept") : "–"}</span>
                      )}
                    </td>
                    <td className={`${cell} pe-4 text-end`}>
                      <div className="flex justify-end gap-2">
                        {hasFiles(c.state) && streams.has(c.sid) && (
                          <Link to={path(cameraAtHref(c.sid, c.from))} className={buttonClass("secondary", "xs")} aria-label={t("openClipFor", { camera: name, time: fmt.dateTime(c.from) })}>
                            {t("openClip")}
                          </Link>
                        )}
                        {canRequest && isActive(c.state) && (
                          <Button
                            size="xs"
                            variant="ghost"
                            disabled={cancel.isPending}
                            aria-label={t("cancelClipFor", { camera: name, time: fmt.dateTime(c.from) })}
                            onClick={() => cancel.mutate(c.id, { onSuccess: () => notify({ type: "success", header: t("clipCancelled") }), onError: (e) => notify({ type: "error", header: t("cancelFailed"), content: e.message }) })}
                          >
                            <Ban aria-hidden className="size-3.5" />
                            {t("cancel")}
                          </Button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Container>
  );
}

/** The translated reason; the station's free-text detail stays available on hover for engineers. */
function ClipWhy({ c }: { c: Clip }) {
  const t = useRecT();
  const r = clipReason(c);
  if (!r) return c.detail ? <p className="max-w-64 text-xs text-fg-muted">{c.detail}</p> : null;
  const text = t(`clipWhy_${r}`, { who: who(c.detail) || "–" });
  return (
    <p className="max-w-64 text-xs text-fg-muted" title={r === "cancelled" || !c.detail ? undefined : c.detail}>
      {text}
    </p>
  );
}

function Progress({ c }: { c: Clip }) {
  const t = useRecT();
  if (!c.files && !c.sent) return null;
  const f = c.files ? Math.min(1, c.sent / c.files) : 0;
  return (
    <div className="mt-1 flex items-center gap-2">
      {c.state === "uploading" && (
        <span aria-hidden className="h-1.5 w-20 overflow-hidden rounded-sm bg-surface-2">
          <span className="block h-full bg-info" style={{ width: `${f * 100}%` }} />
        </span>
      )}
      <span className="text-xs tabular-nums text-fg-muted">{t("sentOf", { sent: c.sent, files: c.files, bytes: fmt.bytes(c.bytes) })}</span>
    </div>
  );
}

function RequestDialog({ draft, rows, nameOf, canKeep, now, onClose }: { draft: Draft; rows: BufferRow[]; nameOf: (sid: string) => string; canKeep: boolean; now: number; onClose: () => void }) {
  const t = useRecT();
  const notify = useNotify();
  const req = useRequestClip();
  const [d, setD] = useState(draft);
  const [tried, setTried] = useState(false);
  const from = Date.parse(d.from ? fromLocalInput(d.from) : "");
  const to = Date.parse(d.to ? fromLocalInput(d.to) : "");
  const err = clipWindowError(from, to, now);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (err) return;
    req.mutate(
      { sid: d.sid, from: new Date(from).toISOString(), to: new Date(to).toISOString(), keep: canKeep && d.keep, ...(d.note.trim() ? { note: d.note.trim() } : {}) },
      {
        onSuccess: () => {
          notify({ type: "success", header: t("clipRequested", { camera: nameOf(d.sid) }) });
          onClose();
        },
      },
    );
  };
  return (
    <Dialog
      open
      title={t("requestTitle")}
      description={t("requestHint")}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {t("cancel")}
          </Button>
          <Button variant="primary" type="submit" form="clip-request" disabled={req.isPending}>
            {t("requestSubmit")}
          </Button>
        </>
      }
    >
      <form id="clip-request" onSubmit={submit} className="flex flex-col gap-3" noValidate>
        <Field label={t("colCamera")}>
          <Select options={rows.map((r) => ({ value: r.sid, label: `${nameOf(r.sid)} (${r.station_id})` }))} value={d.sid} onChange={(e) => setD({ ...d, sid: e.target.value })} />
        </Field>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t("from")}>
            <Input type="datetime-local" value={d.from} onChange={(e) => setD({ ...d, from: e.target.value })} />
          </Field>
          <Field label={t("to")} error={tried && err ? t(`windowError_${err}`) : null}>
            <Input type="datetime-local" value={d.to} onChange={(e) => setD({ ...d, to: e.target.value })} />
          </Field>
        </div>
        <Field label={t("note")} hint={t("noteHint")}>
          <Input value={d.note} maxLength={200} onChange={(e) => setD({ ...d, note: e.target.value })} />
        </Field>
        {canKeep && (
          <Checkbox checked={d.keep} onChange={(v) => setD({ ...d, keep: v })}>
            {t("keepForever")}
          </Checkbox>
        )}
        {req.error && <FieldError id="clip-request-error">{req.error.message}</FieldError>}
      </form>
    </Dialog>
  );
}
