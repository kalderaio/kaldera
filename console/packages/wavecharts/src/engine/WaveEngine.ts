/**
 * The data side of the charts. It runs inside a dedicated worker (worker.ts), or in the page when
 * workers are unavailable (tests). Data is fetched, decoded and kept here; the page only sends view requests and
 * receives a few kilobytes per track.
 *
 * Keys name what is stored: a chart chooses them (for example "seis|FDSN:XX_ST01__H_H_Z" for raw samples and
 * "heli|FDSN:…|1000|bp:0.5:15" for envelope buckets of one width and filter). A filtered view of raw samples is
 * derived on demand and cached under "<key>#<filter>".
 */
import { IdbCache, MemoryCache, type BlobCache } from "../cache";
import { decodeEnvelope, decodeWaveform } from "../format";
import { queryView, rangeExtent, type TraceView, type ViewRange } from "../envelope";
import { butterSos, CausalFilter, filterKey, parseFilter, sosfiltfilt, type Sos } from "../filter";
import { Segment } from "../pyramid";
import { helicorderScale } from "../scale";
import { measureAmplitude, spectrogramOf } from "./analysis";
import { appendLive, isLive } from "./live";
import { cachedRows, cachedWaveform, fetchRows, fetchWaveformCached } from "./persist";
import type { AmplitudePreview, CacheHit, EngineOp, FetchResult, RowSpec, RowsResponse, SpectrogramResponse, ViewResponse, ViewTrack } from "./types";
import { summary } from "./util";
import { toolAmplitude, toolCoda, toolFocal, toolRotate, toolSnippets, toolXcorr } from "./tools";
import { workbenchStack, workbenchStaLta } from "./signal";
import { fetchResponse, windowFi, workbenchParticle, workbenchSpectrum, workbenchTrace, WorkbenchState } from "./workbench";

export const MAX_FILTER_CACHE = 64;

export class WaveEngine {
  data = new Map<string, Segment[]>();
  filtered = new Map<string, Segment[]>();
  sosCache = new Map<string, Sos>();
  live = new Map<string, CausalFilter>();
  liveKeyFilter = new Map<string, string>();

  cache: BlobCache | null = null;
  wb = new WorkbenchState();

  constructor(readonly fetchImpl: typeof fetch = (...a) => fetch(...a)) {}

  /** Uses a cache (tests pass a MemoryCache); null turns caching off. */
  setCache(c: BlobCache | null): void {
    this.cache = c;
  }

  async fetchBody(url: string, token: string | null): Promise<ArrayBuffer | null> {
    const headers: Record<string, string> = { Accept: "application/octet-stream" };
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await this.fetchImpl(url, { headers });
    if (res.status === 204) return null;
    if (!res.ok) {
      const text = (await res.text().catch(() => "")).trim();
      throw Object.assign(new Error(text || res.statusText || `HTTP ${res.status}`), { status: res.status });
    }
    return res.arrayBuffer();
  }

  // ---- cached helicorder rows and waveform windows -----------------------------------------

  cachedRows(key: string, group: string, rows: RowSpec[]): Promise<CacheHit[]> {
    return cachedRows(this, key, group, rows);
  }

  fetchRows(key: string, group: string, url: string, token: string | null, bucketMs: number, rows: RowSpec[], now: number): Promise<boolean[]> {
    return fetchRows(this, key, group, url, token, bucketMs, rows, now);
  }

  cachedWaveform(key: string, cacheKey: string, group: string): Promise<CacheHit> {
    return cachedWaveform(this, key, cacheKey, group);
  }

  fetchWaveformCached(key: string, url: string, token: string | null, cacheKey: string, group: string, final: boolean): Promise<FetchResult> {
    return fetchWaveformCached(this, key, url, token, cacheKey, group, final);
  }

  async handle(m: EngineOp): Promise<unknown> {
    switch (m.op) {
      case "fetchWaveform":
      case "fetchEnvelope": {
        const headers: Record<string, string> = { Accept: "application/octet-stream" };
        if (m.token) headers.Authorization = `Bearer ${m.token}`;
        const res = await this.fetchImpl(m.url, { headers });
        if (res.status === 204) return { status: 204, segments: 0, samples: 0, startMs: null, endMs: null } satisfies FetchResult;
        if (!res.ok) {
          const text = (await res.text().catch(() => "")).trim();
          throw Object.assign(new Error(text || res.statusText || `HTTP ${res.status}`), { status: res.status });
        }
        const buf = await res.arrayBuffer();
        return m.op === "fetchWaveform" ? this.loadWaveform(m.key, buf) : this.loadEnvelope(m.key, buf);
      }
      case "loadWaveform":
        return this.loadWaveform(m.key, m.buffer);
      case "loadEnvelope":
        return this.loadEnvelope(m.key, m.buffer);
      case "appendLive":
        appendLive(this, m.key, m.startMs, m.rate, m.samples, m.filter, m.bucketMs);
        return null;
      case "view":
        return this.view(m.tracks, m.range);
      case "rows":
        return this.rows(m.key, m.rows, m.width);
      case "spectrogram":
        return spectrogramOf(this, m.key, m.filter, m.t0, m.t1, m.fmax);
      case "measure":
        return measureAmplitude(this, m.key, m.t0, m.t1, m.gain, m.gainUnit);
      case "configureCache":
        this.cache = m.namespace ? (typeof indexedDB !== "undefined" ? new IdbCache(m.namespace, m.maxBytes) : new MemoryCache(m.maxBytes)) : null;
        return null;
      case "cachedRows":
        return cachedRows(this, m.key, m.group, m.rows);
      case "fetchRows":
        return fetchRows(this, m.key, m.group, m.url, m.token, m.bucketMs, m.rows, m.now);
      case "cachedWaveform":
        return cachedWaveform(this, m.key, m.cacheKey, m.group);
      case "fetchWaveformCached":
        return fetchWaveformCached(this, m.key, m.url, m.token, m.cacheKey, m.group, m.final);
      case "coverage":
        return (this.data.get(m.key) ?? []).map((s) => [s.startMs, s.endMs]);
      case "drop":
        this.drop(m.prefix);
        return null;
      case "fetchResponse":
        return fetchResponse(this, m.sid, m.url, m.token);
      case "wbTrace":
        return workbenchTrace(this, m.range, m.width);
      case "wbSpectrum":
        return workbenchSpectrum(this, m.range, m.signal, m.noise, m.fi);
      case "wbParticle":
        return workbenchParticle(this, m.ranges, m.window);
      case "wbFi":
        return m.windows.map((w) => windowFi(this, w.key, w.t0, w.t1, m.fi));
      case "toolAmplitude":
        return toolAmplitude(this, m.range, m.window, m.mode);
      case "toolCoda":
        return m.requests.map((q) => toolCoda(this, q));
      case "toolXcorr":
        return toolXcorr(this, m.pairs, m.filter);
      case "toolSnippets":
        return toolSnippets(this, m.items, m.filter, m.points);
      case "toolRotate":
        return toolRotate(this, m.request);
      case "toolFocal":
        return toolFocal(m.motions, m.options);
      case "wbStaLta":
        return workbenchStaLta(this, m.request);
      case "wbStack":
        return workbenchStack(this, m.request);
    }
  }

  // ---- loading ----------------------------------------------------------------------------------------

  loadWaveform(key: string, buf: ArrayBuffer): FetchResult {
    const segs = decodeWaveform(buf);
    const list = this.data.get(key) ?? [];
    let samples = 0;
    for (const s of segs) {
      if (s.samples.length === 0) continue;
      const step = 1000 / s.sampleRate;
      // A segment that exactly repeats one we hold (a re-fetch) replaces it.
      const dup = list.findIndex((x) => x.raw && Math.abs(x.startMs - s.startMs) < step / 2 && x.length === s.samples.length && Math.abs(x.stepMs - step) < 1e-9);
      const seg = new Segment({ startMs: s.startMs, stepMs: step, min: s.samples });
      if (dup >= 0) list[dup] = seg;
      else {
        // Older copies the new segment covers (a cached window, refreshed) give way to it.
        for (let i = list.length - 1; i >= 0; i--) {
          const x = list[i]!;
          if (x.raw && x.startMs >= seg.startMs - step / 2 && x.endMs <= seg.endMs + step / 2) list.splice(i, 1);
        }
        list.push(seg);
      }
      samples += s.samples.length;
    }
    list.sort((a, b) => a.startMs - b.startMs);
    this.data.set(key, list);
    this.invalidateFiltered(key);
    return summary(segs.length, samples, list);
  }

  loadEnvelope(key: string, buf: ArrayBuffer): FetchResult {
    const e = decodeEnvelope(buf);
    const list = (this.data.get(key) ?? []).filter((s) => !(s.startMs >= e.startMs && s.endMs <= e.startMs + e.min.length * e.bucketMs && !isLive(this, key, s)));
    if (e.min.length > 0) list.push(new Segment({ startMs: e.startMs, stepMs: e.bucketMs, min: e.min, max: e.max }));
    list.sort((a, b) => a.startMs - b.startMs);
    this.data.set(key, list);
    return summary(1, e.min.length, list);
  }

  liveSegs = new WeakSet<Segment>();

  /** See live.ts. */
  appendLive(key: string, startMs: number, rate: number, samples: Float32Array, filter: string | undefined, bucketMs: number): void {
    return appendLive(this, key, startMs, rate, samples, filter, bucketMs);
  }

  // ---- views ------------------------------------------------------------------------------------------

  view(tracks: ViewTrack[], range: ViewRange): ViewResponse {
    const out: TraceView[] = [];
    const extents: ([number, number] | null)[] = [];
    for (const t of tracks) {
      const segs = this.segments(t.key, t.filter);
      out.push(queryView(segs, range));
      extents.push(rangeExtent(segs, range.t0, range.t1));
    }
    return { tracks: out, extents };
  }

  rows(key: string, rows: { start: number; end: number }[], width: number): RowsResponse {
    const segs = this.data.get(key) ?? [];
    const views = rows.map((r) => queryView(segs, { t0: r.start, t1: r.end, width }));
    const idx: number[] = [];
    const forScale: Extract<TraceView, { kind: "minmax" }>[] = [];
    views.forEach((v, i) => {
      if (v.kind === "minmax") {
        idx.push(i);
        forScale.push(v);
      }
    });
    const s = helicorderScale(forScale);
    const centres = views.map(() => NaN);
    idx.forEach((i, j) => (centres[i] = s.centres[j]!));
    return { rows: views, halfRange: s.halfRange, centres };
  }

  /** Raw or filtered segments of a key. */
  segments(key: string, filter?: string): Segment[] {
    const base = this.data.get(key) ?? [];
    const f = parseFilter(filter);
    if (!f || base.length === 0 || !base[0]!.raw) return base;
    const ck = `${key}#${filterKey(f)}`;
    const cached = this.filtered.get(ck);
    if (cached) return cached;
    const out: Segment[] = [];
    for (const s of base) {
      const rate = 1000 / s.stepMs;
      let sos: Sos;
      try {
        sos = this.sos(f, rate);
      } catch {
        continue;
      }
      const v = s.values().min;
      let mean = 0;
      for (let i = 0; i < v.length; i++) mean += v[i]!;
      mean /= v.length || 1;
      const x = new Float64Array(v.length);
      for (let i = 0; i < v.length; i++) x[i] = v[i]! - mean;
      out.push(new Segment({ startMs: s.startMs, stepMs: s.stepMs, min: Float32Array.from(sosfiltfilt(sos, x)) }));
    }
    if (this.filtered.size >= MAX_FILTER_CACHE) this.filtered.delete(this.filtered.keys().next().value!);
    this.filtered.set(ck, out);
    return out;
  }

  sos(f: NonNullable<ReturnType<typeof parseFilter>>, rate: number): Sos {
    const k = `${filterKey(f)}@${rate}`;
    let s = this.sosCache.get(k);
    if (!s) {
      s = butterSos(f, rate);
      this.sosCache.set(k, s);
    }
    return s;
  }

  invalidateFiltered(key: string): void {
    for (const k of [...this.filtered.keys()]) if (k.startsWith(`${key}#`)) this.filtered.delete(k);
    for (const k of [...this.wb.corrected.keys()]) if (k.startsWith(`${key}|`)) this.wb.corrected.delete(k);
  }

  drop(prefix: string): void {
    for (const k of [...this.data.keys()]) if (k.startsWith(prefix)) this.data.delete(k);
    for (const k of [...this.filtered.keys()]) if (k.startsWith(prefix)) this.filtered.delete(k);
    for (const k of [...this.wb.corrected.keys()]) if (k.startsWith(prefix)) this.wb.corrected.delete(k);
    for (const k of [...this.live.keys()]) if (k.startsWith(prefix)) {
      this.live.delete(k);
      this.liveKeyFilter.delete(k);
    }
  }

  // ---- spectrogram and amplitude ------------------------------------------------------------------------

  spectrogram(key: string, filter: string | undefined, t0: number, t1: number, fmax?: number): Promise<SpectrogramResponse> {
    return spectrogramOf(this, key, filter, t0, t1, fmax);
  }

  /** The amplitude preview; see analysis.ts. */
  measure(key: string, t0: number, t1: number, gain: number, gainUnit: string): AmplitudePreview {
    return measureAmplitude(this, key, t0, t1, gain, gainUnit);
  }
}
