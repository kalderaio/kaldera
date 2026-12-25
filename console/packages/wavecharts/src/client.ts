/**
 * The page's handle on the data worker. One client can serve several charts; each call returns a promise. When
 * workers are unavailable (tests, very old browsers) the same engine runs in the page.
 */
import { transferables, WaveEngine, type AmplitudePreview, type CacheHit, type EngineOp, type FetchResult, type RowSpec, type RowsResponse, type SpectrogramResponse, type ViewResponse, type ViewTrack } from "./engine";
import type { ViewRange } from "./envelope";
import type { ChannelResponse } from "./dsp/response";
import type { FiBands } from "./dsp/spectrum";
import type { TraceRange, WorkbenchParticle, WorkbenchSpectrum, WorkbenchTrace } from "./engine/workbench";
import type { AmplitudeResult, CodaRequest, RotateRequest, XcorrPair } from "./engine/tools";
import type { AmplitudeMode } from "./dsp/amplitude";
import type { FirstMotion, FocalOptions, FocalResult } from "./dsp/focal";
import type { StackRequest, StaLtaRequest, WorkbenchStack, WorkbenchStaLta } from "./engine/signal";

export class WaveDataError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "WaveDataError";
  }
}

export type WaveClientOptions = {
  /** The session token for data requests (sent as a bearer token by the worker). */
  token: () => string | null;
  /** Base path of the FDSN web services (the console proxies them at /api/fdsnws). */
  fdsnBase?: string;
  inline?: boolean;
  /**
   * The persistent cache's namespace (cacheNamespace(token)): one IndexedDB database per session, so data stays
   * with the person who could read it. Without it nothing is cached across reloads.
   */
  cacheNamespace?: string | null;
  cacheBytes?: number;
};

type Pending = { resolve: (v: unknown) => void; reject: (e: unknown) => void };

export class WaveClient {
  private worker: Worker | null = null;
  private engine: WaveEngine | null = null;
  private seq = 1;
  private pending = new Map<number, Pending>();
  readonly fdsnBase: string;

  constructor(private readonly opts: WaveClientOptions) {
    this.fdsnBase = opts.fdsnBase ?? "/api/fdsnws";
    if (!opts.inline && typeof Worker !== "undefined") {
      try {
        this.worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module", name: "wavecharts" });
        this.worker.onmessage = (e: MessageEvent<{ id: number; ok: boolean; value?: unknown; error?: string; status?: number }>) => {
          const p = this.pending.get(e.data.id);
          if (!p) return;
          this.pending.delete(e.data.id);
          if (e.data.ok) p.resolve(e.data.value);
          else p.reject(new WaveDataError(e.data.error ?? "worker error", e.data.status ?? 0));
        };
        this.worker.onerror = () => {
          // A worker that cannot start (blocked by policy): fall back to the page.
          this.worker?.terminate();
          this.worker = null;
          this.engine ??= new WaveEngine();
          for (const p of this.pending.values()) p.reject(new WaveDataError("worker failed", 0));
          this.pending.clear();
        };
      } catch {
        this.worker = null;
      }
    }
    if (!this.worker) this.engine = new WaveEngine();
    this.cacheEnabled = !!opts.cacheNamespace;
    if (opts.cacheNamespace) void this.call({ op: "configureCache", namespace: opts.cacheNamespace, maxBytes: opts.cacheBytes });
  }

  /** Whether chart data persists across reloads. */
  readonly cacheEnabled: boolean;

  private call<T>(msg: EngineOp, transfer: Transferable[] = []): Promise<T> {
    if (this.engine) {
      return this.engine.handle(msg).then(
        (v) => v as T,
        (e: unknown) => {
          throw new WaveDataError(e instanceof Error ? e.message : String(e), typeof e === "object" && e && "status" in e ? Number((e as { status: number }).status) : 0);
        },
      );
    }
    const id = this.seq++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject });
      this.worker!.postMessage({ id, msg }, transfer);
    });
  }

  waveformUrl(sid: string, startMs: number, endMs: number): string {
    const q = new URLSearchParams({ sid, start: new Date(startMs).toISOString(), end: new Date(endMs).toISOString() });
    return `${this.fdsnBase}/v1/waveform?${q}`;
  }

  /** Envelope request; start must be a multiple of bucketMs (the server refuses others). */
  envelopeUrl(sid: string, startMs: number, endMs: number, bucketMs: number, filter?: string): string {
    const q = new URLSearchParams({ sid, start: new Date(startMs).toISOString(), end: new Date(endMs).toISOString(), bucket_ms: String(bucketMs) });
    if (filter) q.set("filter", filter);
    return `${this.fdsnBase}/v1/envelope?${q}`;
  }

  fetchWaveform(key: string, sid: string, startMs: number, endMs: number): Promise<FetchResult> {
    return this.call({ op: "fetchWaveform", key, url: this.waveformUrl(sid, startMs, endMs), token: this.opts.token() });
  }

  fetchEnvelope(key: string, sid: string, startMs: number, endMs: number, bucketMs: number, filter?: string): Promise<FetchResult> {
    return this.call({ op: "fetchEnvelope", key, url: this.envelopeUrl(sid, startMs, endMs, bucketMs, filter), token: this.opts.token() });
  }

  /** Loads cached helicorder rows (group: the stream, bucket and filter); per row, what the cache had. */
  cachedRows(key: string, group: string, rows: RowSpec[]): Promise<CacheHit[]> {
    return this.call({ op: "cachedRows", key, group, rows });
  }

  /** Fetches contiguous rows as one envelope and caches each; per row, whether it is final. */
  fetchRows(key: string, group: string, sid: string, rows: RowSpec[], endMs: number, bucketMs: number, filter?: string): Promise<boolean[]> {
    const url = this.envelopeUrl(sid, rows[0]!.start, endMs, bucketMs, filter);
    return this.call({ op: "fetchRows", key, group, url, token: this.opts.token(), bucketMs, rows, now: Date.now() });
  }

  cachedWaveform(key: string, sid: string, startMs: number, endMs: number): Promise<CacheHit> {
    return this.call({ op: "cachedWaveform", key, cacheKey: `wave|${sid}|${startMs}|${endMs}`, group: `wave|${sid}|${startMs}` });
  }

  /** Fetches a waveform window and caches it; final when the window can no longer change. */
  fetchWaveformCached(key: string, sid: string, startMs: number, endMs: number, final: boolean): Promise<FetchResult> {
    return this.call({
      op: "fetchWaveformCached",
      key,
      url: this.waveformUrl(sid, startMs, endMs),
      token: this.opts.token(),
      cacheKey: `wave|${sid}|${startMs}|${endMs}`,
      group: `wave|${sid}|${startMs}`,
      final,
    });
  }

  loadWaveform(key: string, buffer: ArrayBuffer): Promise<FetchResult> {
    return this.call({ op: "loadWaveform", key, buffer }, [buffer]);
  }

  loadEnvelope(key: string, buffer: ArrayBuffer): Promise<FetchResult> {
    return this.call({ op: "loadEnvelope", key, buffer }, [buffer]);
  }

  appendLive(key: string, startMs: number, rate: number, samples: ArrayLike<number>, bucketMs: number, filter?: string): Promise<void> {
    const arr = Float32Array.from(samples);
    return this.call({ op: "appendLive", key, startMs, rate, samples: arr, filter, bucketMs }, [arr.buffer]);
  }

  view(tracks: ViewTrack[], range: ViewRange): Promise<ViewResponse> {
    return this.call({ op: "view", tracks, range });
  }

  rows(key: string, rows: { start: number; end: number }[], width: number): Promise<RowsResponse> {
    return this.call({ op: "rows", key, rows, width });
  }

  spectrogram(key: string, t0: number, t1: number, filter?: string, fmax?: number): Promise<SpectrogramResponse> {
    return this.call({ op: "spectrogram", key, filter, t0, t1, fmax });
  }

  measure(key: string, t0: number, t1: number, gain: number, gainUnit: string): Promise<AmplitudePreview> {
    return this.call({ op: "measure", key, t0, t1, gain, gainUnit });
  }

  coverage(key: string): Promise<[number, number][]> {
    return this.call({ op: "coverage", key });
  }

  responseUrl(sid: string, at?: number): string {
    const q = new URLSearchParams({ sid });
    if (at !== undefined) q.set("time", new Date(at).toISOString());
    return `${this.fdsnBase}/v1/response?${q}`;
  }

  /** The channel's orientation, position and instrument response at a time; null when the registry has no epoch. */
  response(sid: string, at?: number): Promise<ChannelResponse | null> {
    return this.call({ op: "fetchResponse", sid, url: this.responseUrl(sid, at), token: this.opts.token() });
  }

  /** A trace range, its response removed (or in counts), as min/max columns; the result is kept for the analyses. */
  workbenchTrace(range: TraceRange, width: number): Promise<WorkbenchTrace> {
    return this.call({ op: "wbTrace", range, width });
  }

  workbenchSpectrum(range: TraceRange, signal: [number, number], noise: [number, number] | null, fi: FiBands | null): Promise<WorkbenchSpectrum> {
    return this.call({ op: "wbSpectrum", range, signal, noise, fi });
  }

  workbenchParticle(ranges: [TraceRange, TraceRange, TraceRange], window: [number, number]): Promise<WorkbenchParticle> {
    return this.call({ op: "wbParticle", ranges, window });
  }

  /** The frequency index of each window, from raw counts. */
  frequencyIndex(windows: { key: string; t0: number; t1: number }[], fi: FiBands): Promise<(number | null)[]> {
    return this.call({ op: "wbFi", windows, fi });
  }

  /** The zero-to-peak or largest peak-to-peak amplitude of a corrected trace range within a window. */
  amplitude(range: TraceRange, window: [number, number], mode: AmplitudeMode): Promise<AmplitudeResult> {
    return this.call({ op: "toolAmplitude", range, window, mode });
  }

  /** Coda ends from held raw counts, as the magnitude application finds them. */
  coda(requests: CodaRequest[]): Promise<({ end: number; durationS: number } | null)[]> {
    return this.call({ op: "toolCoda", requests });
  }

  /** Per pair, the sub-sample shift that aligns a window with its reference, and the correlation. */
  xcorr(pairs: XcorrPair[], filter?: string): Promise<({ shiftMs: number; cc: number } | null)[]> {
    return this.call({ op: "toolXcorr", pairs, filter });
  }

  /** Windows scaled to unit peak, for overlays. */
  snippets(items: { key: string; t0: number; t1: number }[], filter: string | undefined, points: number): Promise<({ y: Float32Array; start: number; stepMs: number } | null)[]> {
    return this.call({ op: "toolSnippets", items, filter, points });
  }

  /** Radial and transverse from two horizontals, stored under the request's out keys. */
  rotate(request: RotateRequest): Promise<{ status: "ok" | "no-data" | "orientation"; assumedOrientation: boolean }> {
    return this.call({ op: "toolRotate", request });
  }

  focal(motions: FirstMotion[], options: FocalOptions = {}): Promise<FocalResult | null> {
    return this.call({ op: "toolFocal", motions, options });
  }

  /** The detector's STA/LTA over a range of raw counts, fed from `lead`, as plot columns and trigger times. */
  staLta(request: StaLtaRequest): Promise<WorkbenchStaLta> {
    return this.call({ op: "wbStaLta", request });
  }

  /** Windows of several channels aligned on anchors (or correlation lags) and stacked. */
  stack(request: StackRequest): Promise<WorkbenchStack> {
    return this.call({ op: "wbStack", request });
  }

  drop(prefix: string): Promise<void> {
    return this.call({ op: "drop", prefix });
  }

  dispose(): void {
    this.worker?.terminate();
    this.worker = null;
    for (const p of this.pending.values()) p.reject(new WaveDataError("disposed", 0));
    this.pending.clear();
  }
}

export { transferables };
