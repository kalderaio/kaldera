import { useEffect, useId, useSyncExternalStore, type ComponentType } from "react";

/**
 * What a page shows, published for the assistant. It is sent with each question as data (never as instructions),
 * and the person sees it in a chip and may leave it out. The shell adds the app and the route.
 */
export type AssistantPageContext = {
  volcano?: string;
  catalogue?: string;
  event?: string | null;
  /** The window being analysed, RFC 3339. */
  selection?: { start: string; end: string };
  /** Stream ids (NET.STA.LOC.CHA or FDSN:…), at most 24. */
  channels?: string[];
  /** Station ids, at most 24. */
  stations?: string[];
  filter?: { kind: "bandpass" | "highpass" | "lowpass"; low_hz?: number; high_hz?: number };
  view?: { start?: string; end?: string; spectrogram?: boolean };
  /** Names for the chip only (a volcano's name, an event's time as shown); never sent. */
  display?: { volcano?: string; event?: string };
};

type Entry = { owner: string; ctx: AssistantPageContext };

let current: Entry | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

/**
 * Publishes the page's context while the calling component is mounted; null publishes nothing. Pass a value that
 * changes only when the context does (a memo), since each new value is published.
 */
export function useAssistantContext(ctx: AssistantPageContext | null): void {
  const owner = useId();
  const key = ctx ? JSON.stringify(ctx) : "";
  useEffect(() => {
    if (!key) return;
    current = { owner, ctx: JSON.parse(key) as AssistantPageContext };
    emit();
    return () => {
      if (current?.owner === owner) {
        current = null;
        emit();
      }
    };
  }, [owner, key]);
}

/** The context the open page publishes, for the assistant panel. */
export function usePublishedAssistantContext(): AssistantPageContext | null {
  return useSyncExternalStore(subscribe, () => current?.ctx ?? null, () => null);
}

/** Renders the page's current view to a PNG for the assistant ("Include view"); null when there is nothing to show. */
export type AssistantSnapshot = () => Promise<Blob | null>;

type SnapshotEntry = { owner: string; take: AssistantSnapshot };
let snapshot: SnapshotEntry | null = null;
const snapshotListeners = new Set<() => void>();
const emitSnapshot = () => snapshotListeners.forEach((l) => l());

/** Offers the page's view as an image while the calling component is mounted; the person decides each time. */
export function useAssistantSnapshot(take: AssistantSnapshot | null): void {
  const owner = useId();
  useEffect(() => {
    if (!take) return;
    snapshot = { owner, take };
    emitSnapshot();
    return () => {
      if (snapshot?.owner === owner) {
        snapshot = null;
        emitSnapshot();
      }
    };
  }, [owner, take]);
}

/** Whether the open page offers a view, for the assistant's composer. */
export function useAssistantSnapshotOffered(): boolean {
  return useSyncExternalStore(
    (l) => {
      snapshotListeners.add(l);
      return () => snapshotListeners.delete(l);
    },
    () => snapshot !== null,
    () => false,
  );
}

/** The open page's view as a PNG, or null. */
export async function takeAssistantSnapshot(): Promise<Blob | null> {
  return snapshot ? snapshot.take() : null;
}

/** The longest edge of a view sent to a model; larger views are scaled down. */
export const SNAPSHOT_MAX_EDGE = 1568;

/**
 * The canvases inside an element (charts) drawn where they appear, on the page's background, as one PNG scaled to at
 * most maxEdge pixels on its longest side.
 */
export async function snapshotCanvases(root: HTMLElement, maxEdge = SNAPSHOT_MAX_EDGE): Promise<Blob | null> {
  const box = root.getBoundingClientRect();
  const canvases = [...root.querySelectorAll("canvas")].filter((c) => c.width > 0 && c.height > 0);
  if (!canvases.length || box.width < 1 || box.height < 1) return null;
  const scale = Math.min(1, maxEdge / Math.max(box.width, box.height));
  const out = document.createElement("canvas");
  out.width = Math.round(box.width * scale);
  out.height = Math.round(box.height * scale);
  const g = out.getContext("2d");
  if (!g) return null;
  g.fillStyle = getComputedStyle(root).backgroundColor || "#ffffff";
  g.fillRect(0, 0, out.width, out.height);
  for (const c of canvases) {
    const r = c.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) continue;
    g.drawImage(c, (r.left - box.left) * scale, (r.top - box.top) * scale, r.width * scale, r.height * scale);
  }
  return new Promise((resolve) => out.toBlob((b) => resolve(b), "image/png"));
}

/** What the shell gives the assistant's panel. */
export type AssistantPanelProps = {
  /** The open app's id and name and the page's path, or null on the console home page. */
  page: { app: string; appName: string; route: string } | null;
  /** "docked" beside a workspace page; "drawer" over other pages. */
  placement: "docked" | "drawer";
  onClose: () => void;
};

export type AssistantPanel = ComponentType<AssistantPanelProps>;
