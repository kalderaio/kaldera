/**
 * Decoders for the chart wire formats. Both are little-endian and versioned.
 *
 *   waveform  "KALW" u8 version=1, u8 pad[3], u32 segments,
 *             per segment: f64 start_ms, f64 sample_rate, u32 n, u32 pad, i32 samples[n]
 *   envelope  "KALE" u8 version=1, u8 pad[3], f64 start_ms, u32 bucket_ms, u32 n, f32 min[n], f32 max[n]
 *             (a bucket without data has min = +Inf, max = −Inf)
 *
 * Samples are copied into fresh typed arrays (the header offsets are not 4-byte aligned for every n), so the
 * response buffer can be dropped right after decoding.
 */

export type RawSegment = { startMs: number; sampleRate: number; samples: Float32Array };
export type EnvelopeBlock = { startMs: number; bucketMs: number; min: Float32Array; max: Float32Array };

export class FormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FormatError";
  }
}

function magic(v: DataView, expect: string): void {
  if (v.byteLength < 8) throw new FormatError("response too short");
  const m = String.fromCharCode(v.getUint8(0), v.getUint8(1), v.getUint8(2), v.getUint8(3));
  if (m !== expect) throw new FormatError(`expected ${expect}, got ${JSON.stringify(m)}`);
  const version = v.getUint8(4);
  if (version !== 1) throw new FormatError(`unsupported ${expect} version ${version}`);
}

export function decodeWaveform(buf: ArrayBuffer): RawSegment[] {
  const v = new DataView(buf);
  magic(v, "KALW");
  const count = v.getUint32(8, true);
  const out: RawSegment[] = [];
  let off = 12;
  for (let s = 0; s < count; s++) {
    if (off + 24 > buf.byteLength) throw new FormatError("truncated segment header");
    const startMs = v.getFloat64(off, true);
    const sampleRate = v.getFloat64(off + 8, true);
    const n = v.getUint32(off + 16, true);
    off += 24;
    if (off + 4 * n > buf.byteLength) throw new FormatError("truncated samples");
    if (!(sampleRate > 0)) throw new FormatError("sample rate must be positive");
    const samples = new Float32Array(n);
    for (let i = 0; i < n; i++) samples[i] = v.getInt32(off + 4 * i, true);
    off += 4 * n;
    out.push({ startMs, sampleRate, samples });
  }
  return out;
}

export function decodeEnvelope(buf: ArrayBuffer): EnvelopeBlock {
  const v = new DataView(buf);
  magic(v, "KALE");
  if (buf.byteLength < 24) throw new FormatError("truncated envelope header");
  const startMs = v.getFloat64(8, true);
  const bucketMs = v.getUint32(16, true);
  const n = v.getUint32(20, true);
  if (24 + 8 * n > buf.byteLength) throw new FormatError("truncated envelope");
  if (bucketMs === 0) throw new FormatError("bucket must be positive");
  const min = new Float32Array(n);
  const max = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    min[i] = v.getFloat32(24 + 4 * i, true);
    max[i] = v.getFloat32(24 + 4 * (n + i), true);
  }
  return { startMs, bucketMs, min, max };
}

/** Test helpers: encode the same formats (the server's side), so decoders are tested against the spec. */
export function encodeWaveform(segs: { startMs: number; sampleRate: number; samples: ArrayLike<number> }[]): ArrayBuffer {
  let size = 12;
  for (const s of segs) size += 24 + 4 * s.samples.length;
  const buf = new ArrayBuffer(size);
  const v = new DataView(buf);
  "KALW".split("").forEach((c, i) => v.setUint8(i, c.charCodeAt(0)));
  v.setUint8(4, 1);
  v.setUint32(8, segs.length, true);
  let off = 12;
  for (const s of segs) {
    v.setFloat64(off, s.startMs, true);
    v.setFloat64(off + 8, s.sampleRate, true);
    v.setUint32(off + 16, s.samples.length, true);
    off += 24;
    for (let i = 0; i < s.samples.length; i++) v.setInt32(off + 4 * i, s.samples[i]!, true);
    off += 4 * s.samples.length;
  }
  return buf;
}

export function encodeEnvelope(e: { startMs: number; bucketMs: number; min: ArrayLike<number>; max: ArrayLike<number> }): ArrayBuffer {
  const n = e.min.length;
  const buf = new ArrayBuffer(24 + 8 * n);
  const v = new DataView(buf);
  "KALE".split("").forEach((c, i) => v.setUint8(i, c.charCodeAt(0)));
  v.setUint8(4, 1);
  v.setFloat64(8, e.startMs, true);
  v.setUint32(16, e.bucketMs, true);
  v.setUint32(20, n, true);
  for (let i = 0; i < n; i++) {
    v.setFloat32(24 + 4 * i, e.min[i]!, true);
    v.setFloat32(24 + 4 * (n + i), e.max[i]!, true);
  }
  return buf;
}
