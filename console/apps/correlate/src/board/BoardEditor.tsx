import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { ArrowLeft, CalendarRange, ChevronDown, Flag, GitCompareArrows, History, LineChart, MoreHorizontal, Pencil, Redo2, Trash2, Undo2 } from "lucide-react";
import { useNotify, zoneLabel } from "@openkaldera/app-sdk";
import { ApiError } from "@openkaldera/sdk";
import { Alert, Badge, Button, buttonClass, EmptyState, IconButton, Menu, useNow, Workspace, type MenuItem } from "@openkaldera/ui";
import { useNetwork, VOLCANO_PARAM } from "@openkaldera/registry";
import { useSaveBoard, type Board } from "../api/boards";
import { useBinned, useContext, useTargets } from "../api/data";
import { makeGrid, stepFor, windowOf, type Grid } from "../model/grid";
import { useHistory } from "../model/history";
import { addSeries, allSeries, changeLane, changeSeries, emptySpec, findSeries, MARKS, MAX_LANES, moveLane, moveSeries, newId, removeLane, removeSeries, STEPS, toTemplate, type NewSeries, type Spec } from "../model/spec";
import { usePerms } from "../perms";
import { dayText, useCT } from "../text";
import { AddData } from "./AddData";
import { CompareDialog, DatesDialog, NoteDialog, SaveDialog, type SaveInput } from "./Dialogs";
import { boardCsv, saveText } from "./export";
import type { LaneActions } from "./Lane";
import { useNames } from "./names";
import { RelationPanel } from "./Relation";
import { SeriesDrawer } from "./SeriesDrawer";
import { Stage, type Span } from "./Stage";
import type { Start } from "./start";
import { Values } from "./Values";

const DAY = 86_400;
const PRESETS = [[7, "last7"], [30, "last30"], [90, "last90"], [180, "last180"], [365, "last365"]] as const;
const TRIGGER = buttonClass("secondary", "sm");

type Asked = { kind: "dates" | "compare" | "save" } | { kind: "note"; from: string; to: string; id?: string; text: string };

export function BoardEditor({ volcano, zone, start, title: firstTitle, board, onSpec }: { volcano: { id: string; name: string }; zone: string; start: Start; title: string; board: Board | null; onSpec?: (s: Spec) => void }) {
  const t = useCT();
  const notify = useNotify();
  const navigate = useNavigate();
  const perms = usePerms();
  const save = useSaveBoard();
  const h = useHistory(start.spec);
  const spec = h.value;
  const { set } = h;
  const [held, setHeld] = useState(board);
  const [clean, setClean] = useState(() => JSON.stringify(start.spec));
  const [asked, setAsked] = useState<Asked | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [relating, setRelating] = useState(!!start.spec.pair);
  const [adding, setAdding] = useState(() => !start.spec.lanes.length || window.innerWidth >= (start.spec.pair ? 1700 : 1360));
  const [seen, setSeen] = useState(false);
  const title = held?.title || firstTitle || t("untitled");
  const isTemplate = held?.kind === "template";
  const dirty = JSON.stringify(spec) !== clean;
  useEffect(() => {
    onSpec?.(spec);
  }, [onSpec, spec]);

  const now = Math.floor(useNow(60_000) / 60_000) * 60;
  const grid = useGrid(spec, zone, now);
  const span = { from: grid.edges[0]!, to: grid.edges[grid.n]! };
  const days = (span.to - span.from) / DAY;
  const targets = useTargets(volcano.id, perms.can);
  const names = useNames(t, targets, grid.step);
  const live = span.to > now;
  const binned = useBinned(spec, volcano.id, grid, live, perms.can);
  const stations = useStations(volcano.id);
  const context = useContext(volcano.id, grid, stations, perms.can);

  useEffect(() => {
    if (!dirty) return;
    const leave = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", leave);
    return () => window.removeEventListener("beforeunload", leave);
  }, [dirty]);
  const { undo, redo } = h;
  useEffect(() => {
    const key = (e: globalThis.KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || (e.target as Element).closest?.("input:not([type=radio]):not([type=checkbox]), textarea, [contenteditable], [role=dialog][aria-modal=true]")) return;
      const k = e.key.toLowerCase();
      if (k !== "z" && !(k === "y" && e.ctrlKey)) return;
      e.preventDefault();
      if (k === "y" || e.shiftKey) redo();
      else undo();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [undo, redo]);

  const openRelation = useCallback(() => {
    setRelating(true);
    if (window.innerWidth < 1700) setAdding(false);
  }, []);
  const latest = useRef(spec);
  latest.current = spec;
  const actions = useMemo<LaneActions>(
    () => ({
      edit: setEditing,
      relate: (id) => {
        const p = latest.current.pair;
        // The series chosen before becomes the first, this one the second.
        const other = p ? (p.b !== id ? p.b : p.a) : allSeries(latest.current).find((s) => s.id !== id)?.id;
        if (other && !(p && (p.a === id || p.b === id))) set((s) => ({ ...s, pair: { a: other, b: id, lag: 0 } }));
        openRelation();
      },
      drop: (id, lane) => set((s) => moveSeries(s, id, lane)),
      change: (lane, change) => set((s) => changeLane(s, lane, change)),
      move: (lane, by) => set((s) => moveLane(s, lane, by)),
      remove: (lane) => set((s) => removeLane(s, lane)),
    }),
    [set, openRelation],
  );
  const add = (x: NewSeries) => set((s) => addSeries(s, x));
  const fix = (from: number, to: number) => set((s) => ({ ...s, range: { kind: "fixed", from: iso(from), to: iso(to) } }));

  const canWrite = perms.can("obslog.boards.write");
  const why = !canWrite ? t("cannotSave") : !spec.lanes.length ? t("emptyTitle") : undefined;
  const mayChange = !!held?.can_edit && canWrite;
  const input = (x: SaveInput) => ({ ...x, volcano: x.kind === "board" ? volcano.id : "", spec: x.kind === "template" ? toTemplate(spec, days) : spec });
  const store = () => {
    if (!held || !mayChange) return setAsked({ kind: "save" });
    const sent = JSON.stringify(spec);
    save.mutate({ id: held.id, input: { ...input(held), version: held.version } }, {
      onSuccess: (b) => {
        setHeld(b);
        setClean(sent);
        notify({ type: "success", header: t("saved") });
      },
    });
  };
  const storeNew = (x: SaveInput) =>
    save.mutate({ id: null, input: input(x) }, {
      onSuccess: (b) => {
        setAsked(null);
        notify({ type: "success", header: t("saved"), content: b.title });
        if (b.kind === "board") navigate(`/correlate/boards/${b.id}?${new URLSearchParams({ [VOLCANO_PARAM]: volcano.id })}`, { replace: !held });
      },
    });
  const conflict = save.error instanceof ApiError && save.error.status === 409;

  const rangeText = spec.range.kind === "fixed" ? t("fixedRange", { from: dayText(span.from, zone), to: dayText(span.to - 1, zone) }) : (() => {
    const preset = PRESETS.find(([n]) => n === spec.range.days);
    return preset ? t(preset[1]) : t("lastN", { n: spec.range.days ?? 90 });
  })();
  const ranges: MenuItem[] = [
    ...PRESETS.map(([n, key]) => ({ key, label: t(key), checked: spec.range.kind === "last" && spec.range.days === n, onSelect: () => set((s) => ({ ...s, range: { kind: "last", days: n } })) })),
    { key: "dates", label: t("fixedDates"), checked: spec.range.kind === "fixed", rule: true, onSelect: () => setAsked({ kind: "dates" }) },
  ];
  const auto = stepFor("auto", span.from, span.to);
  const steps: MenuItem[] = STEPS.map((k) => ({
    key: k, label: k === "auto" ? t("stepAuto", { step: t(`step_${auto}`) }) : t(`step_${k}`), checked: spec.step === k,
    disabled: k === "hour" && days > 32, hint: k === "hour" && days > 32 ? t("hourTooLong") : undefined, onSelect: () => set((s) => ({ ...s, step: k })),
  }));
  const marks: MenuItem[] = MARKS.map((m) => ({ key: m, label: t(`mark_${m}`), checked: spec.marks.includes(m), toggle: true, onSelect: () => set((s) => ({ ...s, marks: MARKS.filter((k) => (k === m ? !s.marks.includes(k) : s.marks.includes(k))) })) }));
  const compareTo = (from: number, label?: string) => set((s) => ({ ...s, compare: { from: iso(from), label: label ?? t("compareFromDay", { day: dayText(from + 60, zone) }) } }));
  const length = span.to - span.from;
  const compares: MenuItem[] = [
    { key: "before", label: t("compareBefore"), onSelect: () => compareTo(span.from - length) },
    { key: "year", label: t("compareYear"), onSelect: () => compareTo(span.from - 365 * DAY) },
    ...[...context.eruptions].sort((a, b) => b.from - a.from).filter((e) => e.from < span.to).slice(0, 5).map((e, i) => {
      const label = t("compareEruption", { day: dayText(e.from, zone) });
      return { key: e.id, label, rule: i === 0, onSelect: () => compareTo(e.from - length, label) };
    }),
    { key: "date", label: t("compareDate"), rule: true, onSelect: () => setAsked({ kind: "compare" }) },
    ...(spec.compare ? [{ key: "stop", label: t("compareStop"), danger: true, rule: true, onSelect: () => set((s) => ({ ...s, compare: null })) }] : []),
  ];
  const more: MenuItem[] = [
    { key: "as", label: t("saveAs"), disabled: !!why, onSelect: () => { save.reset(); setAsked({ kind: "save" }); } },
    { key: "csv", label: t("downloadCsv"), disabled: !spec.lanes.length, onSelect: () => saveText(`${title.replace(/[^\p{L}\p{N}]+/gu, "-").toLowerCase() || "board"}.csv`, boardCsv(spec, grid, binned, names, t("time"))) },
  ];

  const spanText = (from: string, to: string) => t("noteSpan", { from: dayText(Date.parse(from) / 1000, zone), to: dayText(Date.parse(to) / 1000 - 1, zone) });
  const keepNote = (a: Extract<Asked, { kind: "note" }>, text: string) => {
    set((s) => ({ ...s, notes: a.id ? s.notes.map((n) => (n.id === a.id ? { ...n, text } : n)) : [...s.notes, { id: newId("n"), from: a.from, to: a.to, text }].sort((x, y) => x.from.localeCompare(y.from)) }));
    setAsked(null);
  };
  const rain = targets.get("rain")?.targets[0];

  return (
    <>
      <Workspace
        title={title}
        controls={
          <>
            {isTemplate && <Badge tone="info">{t("template")}</Badge>}
            
            <div className="flex flex-wrap items-center gap-1.5">
              <Link to={`/correlate?${new URLSearchParams({ [VOLCANO_PARAM]: volcano.id })}`} aria-label={t("backToBoards")} title={t("backToBoards")} className={buttonClass("ghost", "sm", true)}>
                <ArrowLeft aria-hidden className="size-4" />
              </Link>
              {dirty && (
                <span title={t("unsaved")} className="inline-flex items-center gap-1.5 px-1 text-xs text-warn">
                  <span aria-hidden className="size-2 rounded-full bg-current" />
                  <span className="max-2xl:sr-only">{t("unsaved")}</span>
                </span>
              )}
              <Menu label={t("range")} items={ranges} className={TRIGGER}><CalendarRange aria-hidden className="size-4" />{`${rangeText} (${zoneLabel(zone)})`}<Down /></Menu>
              <Menu label={t("step")} items={steps} className={TRIGGER}>{t(`step_${grid.step}`)}<Down /></Menu>
              <Menu label={t("show")} items={marks} className={TRIGGER}><Flag aria-hidden className="size-4" /><span className="hidden 2xl:inline">{t("show")}</span><Down /></Menu>
              <Menu label={spec.compare ? t("compareTo", { label: spec.compare.label }) : t("compare")} items={compares} className={buttonClass("secondary", "sm") + (spec.compare ? " bg-accent-soft" : "")}><History aria-hidden className="size-4" /><span className="hidden max-w-32 truncate sm:inline 2xl:max-w-64">{spec.compare ? spec.compare.label : t("compare")}</span><Down /></Menu>
            </div>
          </>
        }
        actions={
          <>
            <IconButton icon={Undo2} label={t("undo")} disabled={!h.canUndo} onClick={undo} />
            <IconButton icon={Redo2} label={t("redo")} disabled={!h.canRedo} onClick={redo} />
            <Button size="sm" variant={relating ? "secondary" : "ghost"} aria-label={t("relationship")} title={t("relationship")} aria-expanded={relating} onClick={() => (relating ? setRelating(false) : openRelation())}>
              <GitCompareArrows aria-hidden className="size-4" />
              <span className="hidden sm:inline">{t("relationship")}</span>
            </Button>
            <Button size="sm" variant="primary" loading={save.isPending} disabled={!!why || (mayChange && !dirty)} disabledReason={why} onClick={() => { save.reset(); store(); }}>
              {t("save")}
            </Button>
            <Menu label={t("more")} items={more} className={buttonClass("ghost", "sm", true)}><MoreHorizontal aria-hidden className="size-4" /></Menu>
          </>
        }
        side={{ label: t("addData"), open: adding, onOpenChange: setAdding, children: <AddData spec={spec} targets={targets} names={names} can={perms.can} onAdd={add} /> }}
        bottom={spec.lanes.length ? { label: t("table"), defaultOpen: false, storageKey: "correlate.table", children: <Values spec={spec} grid={grid} binned={binned} names={names} /> } : undefined}
      >
        <div className="flex min-w-0 flex-col lg:min-h-0 lg:flex-1 lg:flex-row">
          <div className="min-w-0 flex-1 overflow-x-clip bg-surface lg:overflow-y-auto">
            <Messages>
              {start.missing.length > 0 && !seen && (
                <Alert type="warning" header={t("missing")} onDismiss={() => setSeen(true)}>
                  <ul>{start.missing.map((m) => <li key={m.name}>{m.name}: {m.why}</li>)}</ul>
                  {isTemplate && <p className="mt-1">{t("missingTemplate")}</p>}
                </Alert>
              )}
              {held && !held.can_edit && dirty && <Alert type="info">{t("notYours")}</Alert>}
              {save.isError && asked?.kind !== "save" && (
                <Alert type="error" header={conflict ? t("conflictTitle") : t("saveFailed")} onDismiss={save.reset} action={conflict && <Button size="sm" onClick={() => { save.reset(); setAsked({ kind: "save" }); }}>{t("saveAs")}</Button>}>
                  {conflict ? t("conflictBody") : save.error.message}
                </Alert>
              )}
              {context.failed.length > 0 && <Alert type="warning">{t("contextFailed", { names: context.failed.map((m) => t(`mark_${m}`)).join(", ") })}</Alert>}
            </Messages>
            {spec.lanes.length === 0 ? (
              <div className="p-6"><EmptyState icon={LineChart} headingLevel={2} title={t("emptyTitle")} description={t("emptyBody")} action={!adding && <Button variant="primary" onClick={() => setAdding(true)}>{t("addData")}</Button>} /></div>
            ) : (
              <Stage
                spec={spec} title={title} grid={grid} binned={binned} names={names} context={context} actions={actions}
                onZoom={(s: Span) => fix(grid.edges[s.a]!, grid.edges[s.b + 1]!)}
                onNote={(s: Span) => setAsked({ kind: "note", from: iso(grid.edges[s.a]!), to: iso(grid.edges[s.b + 1]!), text: "" })}
                footer={spec.notes.length > 0 && (
                  <section aria-label={t("notesTitle")} className="p-3 text-sm">
                    <h2 className="mb-1 text-xs font-semibold text-fg-muted">{t("notesTitle")}</h2>
                    <ol className="flex flex-col">
                      {spec.notes.map((n, i) => (
                        <li key={n.id} className="flex items-start gap-2 border-b border-line py-1.5 last:border-b-0">
                          <span className="mt-0.5 inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded bg-accent px-1 text-xs font-medium text-accent-fg">{i + 1}</span>
                          <div className="min-w-0 flex-1">
                            <p className="whitespace-pre-wrap break-words text-fg">{n.text}</p>
                            <p className="text-xs text-fg-muted">{spanText(n.from, n.to)}, {n.by || t("noteNew")}</p>
                          </div>
                          <span data-figure-skip className="flex">
                            <IconButton icon={Pencil} label={`${t("noteOne", { n: i + 1 })}: ${t("noteTitle")}`} onClick={() => setAsked({ kind: "note", from: n.from, to: n.to, id: n.id, text: n.text })} />
                            <IconButton icon={Trash2} label={`${t("deleteNote")} ${i + 1}`} onClick={() => set((s) => ({ ...s, notes: s.notes.filter((x) => x.id !== n.id) }))} />
                          </span>
                        </li>
                      ))}
                    </ol>
                  </section>
                )}
              />
            )}
          </div>
          {relating && (
            <aside className="border-t border-line bg-surface lg:w-80 lg:shrink-0 lg:overflow-y-auto lg:border-s lg:border-t-0">
              <RelationPanel
                spec={spec} grid={grid} now={now} binned={binned} names={names} targets={targets}
                onPair={(pair) => set((s) => ({ ...s, pair }), "pair")}
                onShift={(id, shift) => set((s) => changeSeries(s, id, { shift }))}
                onDays={() => set((s) => ({ ...s, step: "day" }))}
                onRain={() => rain && spec.lanes.length < MAX_LANES && add({ source: "rain", target: rain.id, slot: 0, style: "bars" })}
                onClose={() => setRelating(false)}
              />
            </aside>
          )}
        </div>
      </Workspace>
      <SeriesDrawer
        spec={spec} id={editing && findSeries(spec, editing) ? editing : null} targets={targets} names={names}
        onChange={(id, change) => set((s) => changeSeries(s, id, change), `${id} ${Object.keys(change).join()}`)}
        onMove={(id, lane) => set((s) => moveSeries(s, id, lane))}
        onRemove={(id) => { setEditing(null); set((s) => removeSeries(s, id)); }}
        onClose={() => setEditing(null)}
      />
      {asked?.kind === "dates" && <DatesDialog from={span.from} to={Math.min(span.to, now)} zone={zone} now={now} onApply={(a, b) => { fix(a, b); setAsked(null); }} onClose={() => setAsked(null)} />}
      {asked?.kind === "compare" && <CompareDialog from={span.from} zone={zone} onApply={(from) => { compareTo(from); setAsked(null); }} onClose={() => setAsked(null)} />}
      {asked?.kind === "note" && <NoteDialog span={spanText(asked.from, asked.to)} text={asked.text} onKeep={(text) => keepNote(asked, text)} onClose={() => setAsked(null)} />}
      {asked?.kind === "save" && (
        <SaveDialog
          start={{ kind: isTemplate ? "template" : "board", title: held || firstTitle ? title : "", description: held?.description ?? "", shared: held?.shared ?? false }}
          busy={save.isPending} error={save.error} onSave={storeNew} onClose={() => { save.reset(); setAsked(null); }}
        />
      )}
    </>
  );
}

const iso = (t: number) => new Date(t * 1000).toISOString();
const Down = () => <ChevronDown aria-hidden className="size-3.5 text-fg-muted" />;
const Messages = ({ children }: { children: React.ReactNode }) => <div className="flex flex-col gap-2 p-2 empty:hidden">{children}</div>;

/** The board's bins. The same ones stay the same object, so a passing minute redraws nothing. */
function useGrid(spec: Spec, zone: string, now: number): Grid {
  const last = useRef<Grid | null>(null);
  const w = windowOf(spec.range.kind === "fixed" && !(Date.parse(spec.range.from ?? "") / 1000 < now) ? emptySpec().range : spec.range, now);
  const next = makeGrid(w.from, w.to, stepFor(spec.step, w.from, w.to), zone);
  const same = last.current && last.current.step === next.step && last.current.n === next.n && last.current.edges[0] === next.edges[0] && last.current.edges[next.n] === next.edges[next.n];
  if (!same) last.current = next;
  return last.current!;
}

function useStations(volcano: string): ReadonlySet<string> {
  const { data } = useNetwork();
  return useMemo(() => new Set(data?.sites.filter((s) => s.kind === "station" && s.monitors.includes(volcano)).map((s) => s.code ?? "")), [data, volcano]);
}
