/** What the engine is asked (EngineOp) and answers, and when stored data counts as final. */
import { type TraceView, type ViewRange } from "../envelope";
import type { FiBands } from "../dsp/spectrum";
import type { TraceRange } from "./workbench";
import type { AmplitudeMode } from "../dsp/amplitude";
import type { FirstMotion, FocalOptions } from "../dsp/focal";
import type { CodaRequest, RotateRequest, XcorrPair } from "./tools";
import type { StackRequest, StaLtaRequest } from "./signal";

export type FetchResult = { status: number; segments: number; samples: number; startMs: number | null; endMs: number | null };

/** What the cache had: "final" needs no request, "stale" is drawn and then refreshed, "none" must be fetched. */
export type CacheHit = "final" | "stale" | "none";

export type RowSpec = { start: number; end: number };

/** A row's data counts as final this long after the row ended (late records are rare and small). */
export const FINAL_AFTER_MS = 10 * 60_000;

export type ViewTrack = { key: string; filter?: string };

export type ViewResponse = { tracks: TraceView[]; extents: ([number, number] | null)[] };

export type RowsResponse = {
  rows: TraceView[];
  /** One amplitude for the whole helicorder and each row's centre. */
  halfRange: number;
  centres: number[];
};

export type SpectrogramResponse = {
  bitmap: ImageBitmap | null;
  /** Raw pixels when ImageBitmap is unavailable (tests). */
  pixels: Uint8ClampedArray | null;
  width: number;
  height: number;
  /** Time covered by the image (frame centres) and its frequency range. */
  t0: number;
  t1: number;
  fmax: number;
} | null;

export type AmplitudePreview = {
  /** Half the peak-to-peak of displacement, in µm, or of counts when the gain is unknown. */
  value: number;
  unit: "µm" | "counts";
  /** The instant of the larger peak. */
  peakMs: number;
  method: "preview-sensitivity-v1";
} | null;

export type EngineOp =
  | { op: "fetchWaveform"; key: string; url: string; token: string | null }
  | { op: "fetchEnvelope"; key: string; url: string; token: string | null }
  | { op: "loadWaveform"; key: string; buffer: ArrayBuffer }
  | { op: "loadEnvelope"; key: string; buffer: ArrayBuffer }
  | { op: "appendLive"; key: string; startMs: number; rate: number; samples: Float32Array; filter?: string; bucketMs: number }
  | { op: "view"; tracks: ViewTrack[]; range: ViewRange }
  | { op: "rows"; key: string; rows: { start: number; end: number }[]; width: number }
  | { op: "spectrogram"; key: string; filter?: string; t0: number; t1: number; fmax?: number }
  | { op: "measure"; key: string; t0: number; t1: number; gain: number; gainUnit: string }
  | { op: "coverage"; key: string }
  | { op: "configureCache"; namespace: string | null; maxBytes?: number }
  | { op: "cachedRows"; key: string; group: string; rows: RowSpec[] }
  | { op: "fetchRows"; key: string; group: string; url: string; token: string | null; bucketMs: number; rows: RowSpec[]; now: number }
  | { op: "cachedWaveform"; key: string; cacheKey: string; group: string }
  | { op: "fetchWaveformCached"; key: string; url: string; token: string | null; cacheKey: string; group: string; final: boolean }
  | { op: "drop"; prefix: string }
  | { op: "fetchResponse"; sid: string; url: string; token: string | null }
  | { op: "wbTrace"; range: TraceRange; width: number }
  | { op: "wbSpectrum"; range: TraceRange; signal: [number, number]; noise: [number, number] | null; fi: FiBands | null }
  | { op: "wbParticle"; ranges: [TraceRange, TraceRange, TraceRange]; window: [number, number] }
  | { op: "wbFi"; windows: { key: string; t0: number; t1: number }[]; fi: FiBands }
  | { op: "toolAmplitude"; range: TraceRange; window: [number, number]; mode: AmplitudeMode }
  | { op: "toolCoda"; requests: CodaRequest[] }
  | { op: "toolXcorr"; pairs: XcorrPair[]; filter?: string }
  | { op: "toolSnippets"; items: { key: string; t0: number; t1: number }[]; filter?: string; points: number }
  | { op: "toolRotate"; request: RotateRequest }
  | { op: "toolFocal"; motions: FirstMotion[]; options: FocalOptions }
  | { op: "wbStaLta"; request: StaLtaRequest }
  | { op: "wbStack"; request: StackRequest };
