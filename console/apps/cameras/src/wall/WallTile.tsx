import { useEffect, useId, useRef, useState, type DragEvent } from "react";
import { Link } from "react-router";
import { Film, Lock, Maximize2, MonitorPlay, MoreVertical, Play, Plus, VideoOff } from "lucide-react";
import { preconnectLive, type LiveTransport, type MediaStream } from "@kalderaio/sdk";
import { ageText, StatusGlyph } from "@kalderaio/ui";
import { camStatus, type Cam } from "../cams";
import { liveHref } from "../links";
import { isStill } from "../model";
import { useOnScreen } from "../shared/hooks";
import { MediaImage } from "../shared/MediaImage";
import { useAppPath } from "../shared/ViewSwitch";
import { fmt, useCamerasT } from "../text";
import { LiveVideo } from "../live/LiveVideo";
import { heldStill, type TilePolicy } from "./layout";

export const DRAG_TILE = "application/x-kaldera-tile";
export const DRAG_CAM = "application/x-kaldera-camera";

/**
 * One tile of the wall: the camera's picture (live video when the policy allows and the tile is on screen, else its
 * newest still at the policy's pace), its name, state and time. Tiles can be dragged onto each other to swap.
 */
export function WallTile({
  cam,
  index,
  cams,
  still,
  policy,
  now,
  relayDown,
  big,
  prefer,
  onOpen,
  onAssign,
  onDropTile,
}: {
  cam: Cam | undefined;
  index: number;
  cams: Cam[];
  /** For a live feed, the station's stills, shown while it does not play. */
  still: MediaStream | undefined;
  policy: TilePolicy;
  now: number;
  relayDown: boolean;
  big: boolean;
  /** HLS for wall displays, where smooth beats a second of delay. */
  prefer?: LiveTransport;
  onOpen: () => void;
  onAssign: (key: string | null) => void;
  onDropTile: (from: number) => void;
}) {
  const t = useCamerasT();
  const path = useAppPath();
  const box = useRef<HTMLDivElement>(null);
  const visible = useOnScreen(box);
  const [over, setOver] = useState(false);
  const pos = index + 1;

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    const tile = e.dataTransfer.getData(DRAG_TILE);
    const key = e.dataTransfer.getData(DRAG_CAM);
    if (tile !== "") onDropTile(Number(tile));
    else if (key) onAssign(key);
  };
  const status = cam ? camStatus(cam, now, relayDown) : null;
  const label = cam ? t("tileLabel", { n: pos, camera: cam.name, place: cam.place, state: t(`status_${status!.label}`) }) : t("tileEmpty", { n: pos });

  return (
    <div
      ref={box}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={onDrop}
      className={`group relative size-full min-h-0 overflow-hidden bg-black max-lg:aspect-video ${over ? "outline-2 -outline-offset-2 outline-accent" : ""}`}
    >
      {cam ? (
        <button
          type="button"
          draggable
          onDragStart={(e) => {
            e.dataTransfer.setData(DRAG_TILE, String(index));
            e.dataTransfer.effectAllowed = "move";
          }}
          onClick={onOpen}
          onPointerEnter={() => cam.feed && !relayDown && preconnectLive(cam.feed.path, cam.feed.jitter_ms)}
          onFocus={() => cam.feed && !relayDown && preconnectLive(cam.feed.path, cam.feed.jitter_ms)}
          aria-label={`${label}. ${big ? t("tileOpenLive") : t("tileEnlarge")}`}
          className="absolute inset-0 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
        >
          <Picture cam={cam} still={still} policy={policy} visible={visible} now={now} relayDown={relayDown} big={big} prefer={prefer} />
        </button>
      ) : (
        <div className="absolute inset-0 flex flex-col items-center justify-center gap-1 border border-dashed border-white/20 text-xs text-white/60">
          <Plus aria-hidden className="size-5" />
          {t("tileDropHint")}
        </div>
      )}
      {cam && status && (
        // At the bottom: cameras burn their own name and time into the top of the frame.
        <div aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 via-black/50 to-transparent px-1.5 pb-1 pt-[var(--d-pad)] text-white">
          <span className="flex items-baseline gap-2">
            <span className="min-w-0 truncate text-xs font-semibold">{cam.name}</span>
            <span className="min-w-0 truncate text-xs text-white/75">{cam.place}</span>
            {cam.stream?.restricted && <Lock className="size-3 shrink-0 self-center" />}
          </span>
          <span className="mt-0.5 flex items-center gap-1.5 text-xs">
            <span className="flex size-3.5 items-center justify-center rounded-full bg-white">
              <StatusGlyph status={status.status} size={10} />
            </span>
            <span className="font-medium">{t(`status_${status.label}`)}</span>
            {status.at && (
              <span className="ms-auto tabular-nums text-white/85">
                {fmt.time(status.at)} · {ageText(Math.max(0, (now - Date.parse(status.at)) / 1000), status.status === "unknown" ? "ok" : status.status)}
              </span>
            )}
          </span>
        </div>
      )}
      <div className="absolute end-1 top-1 flex gap-1 opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100 max-lg:opacity-100">
        {cam && (
          <Link to={path(liveHref(cam.key))} aria-label={t("openLiveOf", { camera: cam.name })} title={t("openLiveOf", { camera: cam.name })} className={chip}>
            <MonitorPlay aria-hidden className="size-4" />
          </Link>
        )}
        {cam && !big && (
          <button type="button" onClick={onOpen} aria-label={t("enlargeTile", { camera: cam.name })} title={t("enlargeTile", { camera: cam.name })} className={chip}>
            <Maximize2 aria-hidden className="size-4" />
          </button>
        )}
        <AssignMenu index={index} cams={cams} current={cam?.key ?? null} onAssign={onAssign} />
      </div>
    </div>
  );
}

const chip = "flex size-6 items-center justify-center rounded bg-black/70 text-white hover:bg-black/90 focus-visible:outline-2 focus-visible:outline-accent";

function AssignMenu({ index, cams, current, onAssign }: { index: number; cams: Cam[]; current: string | null; onAssign: (key: string | null) => void }) {
  const t = useCamerasT();
  const id = useId();
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if (ref.current?.open && !ref.current.contains(e.target as Node)) ref.current.open = false;
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, []);
  return (
    <details ref={ref} className="relative">
      <summary aria-label={t("assignTile", { n: index + 1 })} title={t("assignTile", { n: index + 1 })} className={`${chip} cursor-pointer list-none [&::-webkit-details-marker]:hidden`}>
        <MoreVertical aria-hidden className="size-4" />
      </summary>
      <div className="absolute end-0 z-30 mt-1 w-60 rounded-lg border border-line bg-surface p-2 shadow-card">
        <label htmlFor={id} className="mb-1 block text-xs font-medium text-fg-muted">
          {t("assignTile", { n: index + 1 })}
        </label>
        <select
          id={id}
          value={current ?? ""}
          onChange={(e) => {
            onAssign(e.target.value || null);
            if (ref.current) ref.current.open = false;
          }}
          className="h-8 w-full rounded-md border border-line bg-surface px-2 text-sm text-fg"
        >
          <option value="">{t("tileNone")}</option>
          {cams.map((c) => (
            <option key={c.key} value={c.key}>
              {c.place} · {c.name}
            </option>
          ))}
        </select>
      </div>
    </details>
  );
}

function Picture({
  cam,
  still,
  policy,
  visible,
  now,
  relayDown,
  big,
  prefer,
}: {
  cam: Cam;
  still: MediaStream | undefined;
  policy: TilePolicy;
  visible: boolean;
  now: number;
  relayDown: boolean;
  big: boolean;
  prefer?: LiveTransport;
}) {
  const t = useCamerasT();
  const feed = cam.kind === "live" ? cam.feed : undefined;
  const play = !!feed && policy.video && visible && !relayDown;
  const source = cam.stream && isStill(cam.stream) ? cam.stream : feed ? still : undefined;
  const [held, setHeld] = useState<{ sha: string; at: number } | null>(null);
  const newest = source?.latest?.sha256 ?? null;
  useEffect(() => {
    if (visible) setHeld((h) => heldStill(h, newest, now, policy.refreshMs));
  }, [newest, now, policy.refreshMs, visible]);
  const heldStart = source?.latest && held?.sha === source.latest.sha256 ? source.latest.start : null;
  if (feed && (play || (source && held)))
    return (
      <>
        {!(source && held) && <Placeholder icon={Play} text={t("liveConnecting")} />}
        <LiveVideo
          feed={feed}
          quality={big ? "main" : "sub"}
          on={play}
          prefer={prefer}
          still={source && held ? { sid: source.sid, sha256: held.sha, start: heldStart ?? source.latest?.start ?? new Date(now).toISOString() } : null}
          thumb={!policy.full}
          ageBadge={false}
          now={now}
        />
      </>
    );
  return source && held ? (
    <MediaImage sid={source.sid} sha256={held.sha} alt="" thumb={!policy.full} className="absolute inset-0 size-full" />
  ) : cam.kind === "clip" ? (
    <Placeholder icon={Film} text={cam.stream?.latest ? t("latestClipAt", { time: fmt.dateTime(cam.stream.latest.start) }) : t("nothingYet")} />
  ) : feed ? (
    <Placeholder icon={relayDown ? VideoOff : Play} text={relayDown ? t("status_offline") : t("tileLiveOnFocus")} />
  ) : (
    <Placeholder icon={Film} text={t("nothingYet")} />
  );
}

function Placeholder({ icon: Icon, text }: { icon: typeof Film; text: string }) {
  return (
    <span className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-white/70">
      <Icon aria-hidden className="size-7" />
      <span className="px-2 text-center text-xs">{text}</span>
    </span>
  );
}
