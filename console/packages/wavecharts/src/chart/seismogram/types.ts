/** The seismogram's public types and its layout constants. */
import { Image as ZImage, Rect, Text } from "zrender";
import { type WaveClient } from "../../client";
import { TraceShape } from "../trace";

export type SeismoTrack = {
  id: string;
  sid: string;
  /** "ST01 HHZ" */
  label: string;
  /** Overall sensitivity and its unit (counts per M/S), to show physical values. */
  gain?: number;
  gainUnit?: string;
  /** Picks placed on this track are for this stream (a derived track's source). */
  pickSid?: string;
  /** Derived from two horizontals rotated to radial (R) or transverse (T); sid then only names the data. */
  derive?: Derivation;
};

export type Derivation = { kind: "rotate"; component: "R" | "T"; h1: string; h2: string; backAzimuth: number; pair: { r: string; t: string } };

export type Polarity = "up" | "down" | "uncertain";

export type Phase = "P" | "S";

/** `ref` carries the id of a stored pick along, through moves. */
export type PhasePick = { id: string; trackId: string; sid: string; phase: Phase; time: number; polarity?: Polarity; ref?: string };

/** A pick shown dimmed for the analyst to take into the event (an unassociated one). */
export type CandidatePick = { id: string; sid: string; phase: string; time: number; selected?: boolean };

export type PickWindow = { start: number; end: number };

export type EventSpan = { id: string; start: number; end: number; color: string; label: string; selected?: boolean };

export type Cursor = { time: number; trackId: string | null; text: string } | null;

export type SeismoMode = "pan" | "pick" | "zoom";

export type SeismogramEvents = {
  view: { t0: number; t1: number };
  pickWindow: PickWindow | null;
  picks: PhasePick[];
  cursor: Cursor;
  eventClick: string;
  /** A candidate clicked, or taken with A at the cursor. */
  candidate: { id: string; via: "click" | "key"; x: number; y: number };
  loading: boolean;
  error: string | null;
  mode: SeismoMode;
};

export type SeismogramOptions = {
  client: WaveClient;
  timeZone: string;
  filter?: string | null;
  scaling?: "shared" | "track";
  /** Pick mode on start. */
  mode?: SeismoMode;
  label?: string;
  devicePixelRatio?: number;
};

export const AXIS_H = 26;

export const GUTTER = 116;

export const RIGHT = 10;

export const GAP = 3;

export const EDGE_PX = 6;

export const MAX_VIEW_MS = 2 * 3600_000;

export const MIN_VIEW_MS = 200;

export const FETCH_LIMIT_MS = 30 * 60_000;

export type ViewReq = { t0: number; t1: number; columns: number; tracks: SeismoTrack[]; filter: string | null };

export type TrackEls = { trace: TraceShape; bg: Rect; label: Text; sub: Text; spec: ZImage; specKey: string; clip: Rect };
