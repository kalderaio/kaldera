/**
 * Instrument responses as the platform serves them (GET /v1/response, StationXML stages in JSON), evaluated over
 * frequency: poles and zeros (Laplace in rad/s or Hz, or digital), coefficient filters, FIR filters and pure gains,
 * multiplied stage by stage as evalresp does. Polynomial stages (non-linear sensors) have no frequency response.
 */

export type ResponseStage = {
  kind: "paz" | "coefficients" | "fir" | "polynomial" | "gain";
  name?: string;
  input_units: string;
  output_units: string;
  gain: number;
  gain_frequency: number;
  transfer?: string;
  normalization_factor?: number;
  normalization_frequency?: number;
  zeros?: [number, number][];
  poles?: [number, number][];
  symmetry?: string;
  coefficients?: number[];
  numerators?: number[];
  denominators?: number[];
  decimation?: { input_sample_rate: number; factor: number; offset: number; delay: number; correction: number } | null;
};

export type InstrumentResponse = { input_units: string; sensitivity: number; frequency: number; stages: ResponseStage[] };

export type ChannelResponse = {
  sid: string;
  network: string;
  station: string;
  location: string;
  channel: string;
  sample_rate: number;
  azimuth_deg: number;
  dip_deg: number;
  latitude: number;
  longitude: number;
  elevation_m: number;
  start?: string | null;
  end?: string | null;
  sensitivity: { value: number; frequency: number; input_units: string } | null;
  response: InstrumentResponse | null;
};

/** What can be removed: the full response, the overall sensitivity alone (a flat gain), or nothing. */
export type ResponseKind = "full" | "sensitivity" | "none";

/** The ground motion a sensor measures, from its input units. */
export type Quantity = "displacement" | "velocity" | "acceleration";

export function quantityOf(units: string): Quantity | null {
  const u = units.toUpperCase().replace(/\s/g, "");
  if (u === "M" || u === "NM" || u === "MM" || u === "CM") return "displacement";
  if (u === "M/S" || u === "NM/S" || u === "MM/S" || u === "CM/S") return "velocity";
  if (u === "M/S**2" || u === "M/S2" || u === "M/S/S" || u === "NM/S**2" || u === "MM/S**2" || u === "CM/S**2") return "acceleration";
  return null;
}

/** Metres per input unit (nm/s → 1e-9). */
export function unitScale(units: string): number {
  const u = units.toUpperCase().replace(/\s/g, "");
  if (u.startsWith("NM")) return 1e-9;
  if (u.startsWith("MM")) return 1e-3;
  if (u.startsWith("CM")) return 1e-2;
  return 1;
}

export function responseKind(c: ChannelResponse | null): ResponseKind {
  if (!c) return "none";
  if (c.response && c.response.stages.length > 0 && quantityOf(c.response.input_units)) return "full";
  const s = c.sensitivity ?? (c.response ? { value: c.response.sensitivity, input_units: c.response.input_units } : null);
  if (s && s.value > 0 && quantityOf(s.input_units)) return "sensitivity";
  return "none";
}

type C = [number, number];
const cmul = (a: C, b: C): C => [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]];

/** One poles-and-zeros stage at frequency f (Hz), normalisation factor included, stage gain not. */
export function pazAt(st: ResponseStage, f: number): C {
  const transfer = (st.transfer ?? "").toUpperCase();
  let sr = 0;
  let si: number;
  if (transfer.startsWith("DIGITAL")) {
    const w = (2 * Math.PI * f) / (st.decimation?.input_sample_rate || 1);
    sr = Math.cos(w);
    si = Math.sin(w);
  } else si = transfer.includes("HERTZ") ? f : 2 * Math.PI * f;
  let hr = st.normalization_factor ?? 1;
  let hi = 0;
  for (const z of st.zeros ?? []) {
    const ar = sr - z[0];
    const ai = si - z[1];
    const t = hr * ar - hi * ai;
    hi = hr * ai + hi * ar;
    hr = t;
  }
  for (const p of st.poles ?? []) {
    const ar = sr - p[0];
    const ai = si - p[1];
    const d = ar * ar + ai * ai;
    const t = (hr * ar + hi * ai) / d;
    hi = (hi * ar - hr * ai) / d;
    hr = t;
  }
  return [hr, hi];
}

/** A coefficients stage at f: N/D in z⁻¹ when digital, in s when analogue, normalised like an FIR. */
function coefficientsAt(st: ResponseStage, f: number): C {
  const num = st.numerators ?? [];
  const den = st.denominators ?? [];
  if (num.length === 0 && den.length === 0) return [1, 0];
  const transfer = (st.transfer ?? "DIGITAL").toUpperCase();
  const digital = transfer.startsWith("DIGITAL");
  const fs = st.decimation?.input_sample_rate ?? 0;
  if (digital && !(fs > 0)) return [1, 0];
  const poly = (c: number[], fr: number): C => {
    if (c.length === 0) return [1, 0];
    let re = 0;
    let im = 0;
    if (digital) {
      const w = (2 * Math.PI * fr) / fs;
      for (let k = 0; k < c.length; k++) {
        re += c[k]! * Math.cos(w * k);
        im -= c[k]! * Math.sin(w * k);
      }
      return [re, im];
    }
    const s: C = [0, transfer.includes("HERTZ") ? fr : 2 * Math.PI * fr];
    let p: C = [1, 0];
    for (let k = 0; k < c.length; k++) {
      re += c[k]! * p[0];
      im += c[k]! * p[1];
      p = cmul(p, s);
    }
    return [re, im];
  };
  const at = (fr: number): C => {
    const [nr, ni] = poly(num, fr);
    const [dr, di] = poly(den, fr);
    const d = dr * dr + di * di || 1;
    return [(nr * dr + ni * di) / d, (ni * dr - nr * di) / d];
  };
  let h = at(f);
  if (digital) {
    const ph = 2 * Math.PI * f * (st.decimation?.correction ?? 0);
    h = cmul(h, [Math.cos(ph), Math.sin(ph)]);
  }
  const ref = Math.hypot(...at(st.gain_frequency || 0)) || 1;
  return [h[0] / ref, h[1] / ref];
}

/** An FIR stage at f, normalised to its value at the stage's gain frequency (StationXML gives the gain separately). */
function firAt(st: ResponseStage, f: number): C {
  const c = expandFir(st);
  const fs = st.decimation?.input_sample_rate ?? 0;
  if (c.length === 0 || !(fs > 0)) return [1, 0];
  const at = (fr: number): C => {
    let re = 0;
    let im = 0;
    const w = (2 * Math.PI * fr) / fs;
    for (let k = 0; k < c.length; k++) {
      re += c[k]! * Math.cos(w * k);
      im -= c[k]! * Math.sin(w * k);
    }
    return [re, im];
  };
  // The delay the stage's correction removes is taken out, so only the amplitude and residual phase remain.
  const h = at(f);
  const delay = st.decimation?.correction ?? 0;
  const ph = 2 * Math.PI * f * delay;
  const shifted = cmul(h, [Math.cos(ph), Math.sin(ph)]);
  const ref = Math.hypot(...at(st.gain_frequency || 0)) || 1;
  return [shifted[0] / ref, shifted[1] / ref];
}

export function expandFir(st: ResponseStage): number[] {
  const c = st.coefficients ?? [];
  const sym = (st.symmetry ?? "NONE").toUpperCase();
  if (sym === "EVEN") return [...c, ...[...c].reverse()];
  if (sym === "ODD") return [...c, ...c.slice(0, -1).reverse()];
  return c;
}

/**
 * The response at frequencies f (Hz): counts per input unit, complex. With "sensitivity", a flat gain. Each stage
 * contributes its gain times its normalised shape; PAZ stages are normalised to 1 at their normalisation frequency.
 */
export function evaluateResponse(c: ChannelResponse, freqs: ArrayLike<number>): { re: Float64Array; im: Float64Array } {
  const n = freqs.length;
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  const kind = responseKind(c);
  if (kind === "sensitivity") {
    const s = c.sensitivity ?? { value: c.response!.sensitivity, input_units: c.response!.input_units };
    re.fill(s.value);
    return { re, im };
  }
  if (kind === "none") return { re, im };
  const stages = c.response!.stages;
  const gain = stages.reduce((g, st) => g * (st.gain || 1), 1);
  const shaped = stages.filter((st) => st.kind === "paz" || st.kind === "fir" || st.kind === "coefficients");
  for (let i = 0; i < n; i++) {
    const f = freqs[i]!;
    let hr = gain;
    let hi = 0;
    for (const st of shaped) {
      const [sr, si] = st.kind === "paz" ? pazAt(st, f) : st.kind === "fir" ? firAt(st, f) : coefficientsAt(st, f);
      const t = hr * sr - hi * si;
      hi = hr * si + hi * sr;
      hr = t;
    }
    re[i] = hr;
    im[i] = hi;
  }
  return { re, im };
}

/** Wood-Anderson torsion seismometer, displacement to displacement: magnification 2080, free period 0.8 s and damping
 * 0.7 of critical, the set measured and recommended by Uhrhammer & Collins (1990). The older 2800 goes with 0.8; the two
 * must not be mixed (up to 0.06 in ML near 1 Hz). */
const WOOD_ANDERSON: ResponseStage = {
  kind: "paz",
  input_units: "M",
  output_units: "M",
  gain: 1,
  gain_frequency: 0,
  transfer: "LAPLACE (RADIANS/SECOND)",
  normalization_factor: 2080,
  zeros: [[0, 0], [0, 0]],
  poles: [[-5.49779, 5.60886], [-5.49779, -5.60886]],
};

export function woodAndersonAt(f: number): C {
  return pazAt(WOOD_ANDERSON, f);
}
