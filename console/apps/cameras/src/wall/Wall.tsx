import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { ArrowLeft, Camera, Maximize, Minimize, Monitor, PanelRightClose, PanelRightOpen } from "lucide-react";
import { Button, EmptyState, ErrorState, IconButton, Loading, StatusGlyph, useNow, type Freshness } from "@openkaldera/ui";
import { groupByPlace, stillFor, type Cam } from "../cams";
import { galleryHref, liveHref } from "../links";
import { wallVerdict } from "../model";
import { isShortcut, readStored, useCams, useStoredFlag, useWide, writeStored } from "../shared/hooks";
import { Workspace } from "../shared/Workspace";
import { KIND_ICON } from "../live/CameraList";
import { useAppPath } from "../shared/ViewSwitch";
import { useCamerasT } from "../text";
import { assign, gridOf, LAYOUTS, parseWall, swap, tilePolicy, wallParams, wallQuery, type LayoutId, type WallState } from "./layout";
import { DRAG_CAM, WallTile } from "./WallTile";

const STORE = "kal.cameras.wall";
const LAYOUT_LABEL: Record<LayoutId, string> = { "1": "1", "2x2": "2×2", "3x3": "3×3", "4x4": "4×4", "1+5": "1+5" };

/**
 * Every camera on one screen in a chosen grid. The layout and which camera is on which tile are in the address
 * (layout, tiles, focus) and remembered for next time; ?wall=1 shows the wall alone for a room display.
 */
export function Wall() {
  const t = useCamerasT();
  const data = useCams();
  const { cams } = data;
  const now = useNow(15_000);
  const wide = useWide();
  const navigate = useNavigate();
  const path = useAppPath();
  const [params, setParams] = useSearchParams();
  const [palette, setPalette] = useStoredFlag("kal.cameras.palette", false);
  const [fullscreen, setFullscreen] = useState(false);
  const kiosk = params.get("wall") === "1";
  const keys = useMemo(() => cams.map((c) => c.key), [cams]);
  const byKey = useMemo(() => new Map(cams.map((c) => [c.key, c])), [cams]);
  const state = useMemo(() => parseWall(params, readStored(STORE), keys), [params, keys]);
  const ready = !data.pending && keys.length > 0;

  const update = useCallback(
    (next: WallState, replace = false) => {
      writeStored(STORE, wallQuery(next));
      setParams((prev) => wallParams(prev, next), { replace });
    },
    [setParams],
  );
  // A wall opened without a layout in its address gets the remembered one written in, so it can be shared.
  useEffect(() => {
    if (ready && !params.get("layout")) setParams((prev) => wallParams(prev, state), { replace: true });
  }, [ready, params, state, setParams]);

  useEffect(() => {
    const sync = () => setFullscreen(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", sync);
    return () => document.removeEventListener("fullscreenchange", sync);
  }, []);
  const toggleFullscreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
    else void document.documentElement.requestFullscreen?.().catch(() => undefined);
  };

  const { layout, tiles, focus } = state;
  const grid = gridOf(layout);
  const enlarged = focus !== null && layout !== "1+5" && grid.places.length > 1 ? focus : null;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isShortcut(e)) return;
      if (e.key === "Escape" && focus !== null) update({ ...state, focus: null }, true);
      else if (e.key === "f" || e.key === "F") toggleFullscreen();
      else if (/^[1-5]$/.test(e.key)) update({ ...state, layout: LAYOUTS[Number(e.key) - 1]!, focus: null });
      else return;
      e.preventDefault();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  });

  const open = (i: number) => {
    const cam = tiles[i] ? byKey.get(tiles[i]!) : undefined;
    if (layout === "1+5" && i !== 0) update({ ...state, tiles: swap(tiles, 0, i), focus: null });
    else if (enlarged === i || grid.places.length === 1 || (layout === "1+5" && i === 0)) cam && navigate(path(liveHref(cam.key)));
    else update({ ...state, focus: i });
  };
  const addToWall = (key: string) => {
    const empty = tiles.indexOf(null);
    update({ ...state, tiles: assign(tiles, empty >= 0 ? empty : tiles.length - 1, key) });
  };

  const focusedCam = focus !== null && tiles[focus] ? byKey.get(tiles[focus]!) : undefined;
  const hrefs = { live: liveHref(focusedCam?.key ?? tiles.find(Boolean) ?? null), wall: "", gallery: galleryHref(focusedCam, cams) };
  const shown = enlarged !== null ? [enlarged] : grid.places.map((_, i) => i);

  const toolbar = (
    <>
      <Headline cams={cams} now={now} />
      <div role="radiogroup" aria-label={t("layout")} className="inline-flex overflow-hidden rounded-md border border-line bg-surface">
        {LAYOUTS.map((l) => (
          <button
            key={l}
            type="button"
            role="radio"
            aria-checked={l === layout}
            aria-label={t(`layout_${l === "1+5" ? "focus" : l}`)}
            title={t(`layout_${l === "1+5" ? "focus" : l}`)}
            onClick={() => update({ ...state, layout: l, focus: null })}
            className={`inline-flex h-7 min-w-9 items-center justify-center px-2 text-xs tabular-nums focus-visible:relative focus-visible:outline-2 focus-visible:outline-accent ${l === layout ? "bg-accent-soft font-semibold text-fg" : "text-fg-muted hover:bg-surface-2"}`}
          >
            <LayoutGlyph layout={l} />
            <span className="sr-only sm:not-sr-only sm:ms-1">{LAYOUT_LABEL[l]}</span>
          </button>
        ))}
      </div>
      {!kiosk && wide && (
        <IconButton icon={palette ? PanelRightClose : PanelRightOpen} label={palette ? t("hideCameraList") : t("showCameraList")} aria-expanded={palette} onClick={() => setPalette(!palette)} />
      )}
      {!kiosk && (
        <Button size="sm" onClick={() => navigate({ search: `?${wallParams(params, { ...state, focus: null })}&wall=1` })} className="max-md:hidden">
          <Monitor aria-hidden className="size-4" />
          {t("wallDisplay")}
        </Button>
      )}
      <IconButton icon={fullscreen ? Minimize : Maximize} label={fullscreen ? t("exitFullscreen") : t("fullscreen")} onClick={toggleFullscreen} />
    </>
  );

  return (
    <Workspace title={t("title")} view="wall" hrefs={hrefs} actions={toolbar} kiosk={kiosk}>
      {data.pending ? (
        <Loading />
      ) : data.error ? (
        <ErrorState error={data.error} onRetry={data.retry} />
      ) : cams.length === 0 ? (
        <EmptyState icon={Camera} title={t("noCameras")} description={t("noCamerasHint")} />
      ) : (
        <div className="flex min-h-0 flex-1">
          <div className="relative flex min-h-0 min-w-0 flex-1 flex-col bg-black">
            {enlarged !== null && (
              <div className="flex items-center gap-2 border-b border-white/10 bg-black px-2 py-1">
                <Button size="sm" variant="ghost" className="text-white hover:bg-white/10" onClick={() => update({ ...state, focus: null })}>
                  <ArrowLeft aria-hidden className="size-4" />
                  {t("backToWall")}
                </Button>
              </div>
            )}
            <ul
              aria-label={t("wallTiles")}
              className="grid min-h-0 flex-1 gap-0.5 p-0.5 max-lg:grid-cols-1 max-lg:auto-rows-auto"
              style={wide ? { gridTemplateColumns: `repeat(${enlarged !== null ? 1 : grid.cols}, minmax(0, 1fr))`, gridTemplateRows: `repeat(${enlarged !== null ? 1 : grid.rows}, minmax(0, 1fr))` } : undefined}
            >
              {shown.map((i) => {
                const p = grid.places[i]!;
                const cam = tiles[i] ? byKey.get(tiles[i]!) : undefined;
                const big = enlarged === i || grid.places.length === 1 || (layout === "1+5" && i === 0);
                return (
                  <li key={i} className="min-h-0 min-w-0" style={wide && enlarged === null ? { gridColumn: `${p.col} / span ${p.colSpan}`, gridRow: `${p.row} / span ${p.rowSpan}` } : undefined}>
                    <WallTile
                      cam={cam}
                      index={i}
                      cams={cams}
                      still={stillFor(cam, cams)}
                      policy={tilePolicy(layout, i, enlarged)}
                      now={now}
                      relayDown={data.relayDown}
                      big={big}
                      prefer={kiosk ? "hls" : "webrtc"}
                      onOpen={() => open(i)}
                      onAssign={(key) => update({ ...state, tiles: assign(tiles, i, key) })}
                      onDropTile={(from) => update({ ...state, tiles: swap(tiles, from, i) })}
                    />
                  </li>
                );
              })}
            </ul>
          </div>
          {!kiosk && wide && palette && <Palette cams={cams} onWall={new Set(tiles.filter(Boolean) as string[])} onAdd={addToWall} />}
        </div>
      )}
    </Workspace>
  );
}

function Palette({ cams, onWall, onAdd }: { cams: Cam[]; onWall: Set<string>; onAdd: (key: string) => void }) {
  const t = useCamerasT();
  return (
    <aside aria-label={t("camerasLegend")} className="flex w-60 shrink-0 flex-col border-s border-line bg-surface">
      <p className="border-b border-line px-[min(0.75rem,var(--d-pad))] py-2 text-xs text-fg-muted">{t("paletteHint")}</p>
      <div className="min-h-0 flex-1 overflow-y-auto py-1">
        {groupByPlace(cams).map(([place, list]) => (
          <section key={place} aria-label={place}>
            <h2 className="px-[min(0.75rem,var(--d-pad))] pb-0.5 pt-2 text-xs font-semibold uppercase tracking-wide text-fg-muted">{place}</h2>
            <ul>
              {list.map((c) => {
                const Icon = KIND_ICON[c.kind];
                const shown = onWall.has(c.key);
                return (
                  <li key={c.key}>
                    <button
                      type="button"
                      draggable
                      onDragStart={(e) => {
                        e.dataTransfer.setData(DRAG_CAM, c.key);
                        e.dataTransfer.effectAllowed = "copy";
                      }}
                      onClick={() => onAdd(c.key)}
                      aria-label={shown ? t("paletteOnWall", { camera: c.name }) : t("paletteAdd", { camera: c.name })}
                      className="flex w-full cursor-grab items-center gap-2 px-[min(0.75rem,var(--d-pad))] py-1.5 text-start text-sm text-fg hover:bg-surface-2 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
                    >
                      <Icon aria-hidden className="size-4 shrink-0 text-fg-muted" />
                      <span className="min-w-0 flex-1 truncate">{c.name}</span>
                      {shown && <span aria-hidden className="size-1.5 rounded-full bg-accent" />}
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>
    </aside>
  );
}

function LayoutGlyph({ layout }: { layout: LayoutId }) {
  const g = gridOf(layout);
  const u = 14 / g.cols;
  return (
    <svg aria-hidden viewBox="0 0 14 14" className="size-3.5">
      {g.places.map((p, i) => (
        <rect key={i} x={(p.col - 1) * u + 0.5} y={(p.row - 1) * u + 0.5} width={p.colSpan * u - 1} height={p.rowSpan * u - 1} rx={0.8} fill="currentColor" opacity={0.75} />
      ))}
    </svg>
  );
}

function Headline({ cams, now }: { cams: Cam[]; now: number }) {
  const t = useCamerasT();
  const streams = cams.flatMap((c) => (c.stream ? [c.stream] : []));
  const v = wallVerdict(streams, now);
  const status: Freshness = v.kind === "ok" ? "ok" : v.kind === "problems" ? v.status : "unknown";
  const text = v.kind === "ok" ? t("verdictOk", { count: v.cameras }) : v.kind === "problems" ? t("verdictProblems", { count: v.problems.length, total: streams.length }) : t("verdictNone");
  return (
    <p role="status" className="me-auto inline-flex items-center gap-1.5 text-sm text-fg max-sm:basis-full">
      <StatusGlyph status={status} size={12} />
      {text}
    </p>
  );
}
