import { describe, expect, it } from "vitest";
import type { PhasePick, SeismoTrack } from "@openkaldera/wavecharts";
import type { CatalogEvent, StationPosition, Volcano } from "../../api";
import { bankRange } from "../dock/panels/FilterBankPanel";
import { defaultBands, formatBands, logBands, parseBands } from "./filterBank";
import { firstMotions } from "./firstMotion";
import { geometry, positionOf } from "./geometry";
import { mdSettings, METHOD, mlWa, reviewBody, savedReview, summarise, waSettings, WA_DEFAULTS, type StationRow } from "./magnitude";
import { applyProposals, combine, pairings, refineSettings } from "./refine";
import { horizontalPairs, rotateTracks } from "./rotation";

const vol = (p: Record<string, unknown>) => ({ id: "v", display_name: "V", timezone: "UTC", ...p }) as unknown as Volcano;
const pick = (id: string, sid: string, phase: "P" | "S", time: number, polarity?: PhasePick["polarity"]): PhasePick => ({ id, trackId: id, sid, phase, time, polarity });
const T0 = Date.UTC(2026, 0, 1);

describe("magnitudes", () => {
  it("uses Hutton-Boore unless the volcano sets its own constants", () => {
    expect(waSettings(null)).toEqual(WA_DEFAULTS);
    const s = waSettings(vol({ magnitude: { wa: { amplitude: "peak-to-peak", a: 1, b: 0.001, c: 0.5, calibrated: true } } }));
    expect(s).toEqual({ amplitude: "peak-to-peak", a: 1, b: 0.001, c: 0.5, calibrated: true });
    expect(mlWa(1, 100, WA_DEFAULTS)).toBeCloseTo(1.11 * 2 + 0.189 + 0.591, 6);
  });

  const row = (sid: string, amp: number, r: number, tauS: number, useMl = true, useMd = true): StationRow => ({
    sid,
    label: sid,
    hypocentralKm: r,
    epicentralKm: r,
    peak: { value: amp, at: T0 + 1000, at2: null, periodS: 0.2 },
    onset: T0,
    codaEnd: T0 + tauS * 1000,
    useMl,
    useMd,
  });

  it("averages kept stations and gives residuals for all", () => {
    const md = mdSettings(null);
    const s = summarise([row("A", 1, 10, 20), row("B", 10, 10, 40), row("C", 1000, 10, 80, false, false)], WA_DEFAULTS, md);
    const mlA = mlWa(1, 10, WA_DEFAULTS);
    expect(s.ml!.count).toBe(2);
    expect(s.ml!.value).toBeCloseTo(mlA + 0.5, 6);
    expect(s.rows[2]!.mlResidual).toBeCloseTo(3 - 0.5, 6);
    expect(s.md!.count).toBe(2);
    expect(s.md!.value).toBeCloseTo(-0.87 + 2 * ((Math.log10(20) + Math.log10(40)) / 2) + 0.0035 * 10, 6);
  });

  it("sends manual amplitudes with exclusions and round-trips them", () => {
    const s = summarise([row("A", 2, 10, 20), row("B", 4, 12, 30, false, true)], WA_DEFAULTS, mdSettings(null));
    const body = reviewBody(7, s, WA_DEFAULTS, "ML");
    expect(body.based_on_version).toBe(7);
    expect(body.preferred).toBe("ML");
    expect(body.amplitudes.filter((a) => a.type === "AML").map((a) => [a.sid, a.excluded, a.method])).toEqual([
      ["A", false, METHOD.ampZp],
      ["B", true, METHOD.ampZp],
    ]);
    expect(body.amplitudes.find((a) => a.type === "END" && a.sid === "B")!.value).toBe(30);
    expect(body.magnitudes.map((m) => m.type)).toEqual(["ML", "Md"]);
    expect(reviewBody(7, { ...s, md: null }, WA_DEFAULTS, "Md").preferred).toBe("");

    const ev = { amplitudes: body.amplitudes.map((a) => ({ ...a, evaluation_mode: "manual" })) } as unknown as CatalogEvent;
    const back = savedReview(ev);
    expect(back.peak.get("A")!.value).toBe(2);
    expect(back.excludedMl.has("B")).toBe(true);
    expect(back.coda.get("A")).toBe(T0 + 20_000);
  });
});

describe("pick refinement", () => {
  it("caps the similarity settings and combines shifts by CC", () => {
    expect(refineSettings(vol({ similarity: { band_hz: [1, 8], max_lag_s: 2, cc_threshold: 0.95 } }))).toMatchObject({ filter: "bp:1:8", maxLagMs: 500, minCc: 0.9 });
    const picks = [pick("p", "S1Z", "P", T0), pick("s", "S1Z", "S", T0 + 2000)];
    const ref = (id: string) => ({ id, picks: [{ sid: "S1Z", phase: "P", time: new Date(T0).toISOString() }] }) as unknown as CatalogEvent;
    const pairs = pairings(picks, [ref("r1"), ref("r2"), ref("r3")]);
    expect(pairs).toHaveLength(3);
    const props = combine(pairs, [{ shiftMs: 12, cc: 0.9 }, { shiftMs: 14, cc: 0.95 }, { shiftMs: -200, cc: 0.3 }], 0.7);
    const p = props.get("p")!;
    expect(p.refs).toBe(2);
    expect(p.shiftMs).toBeGreaterThanOrEqual(12);
    expect(p.shiftMs).toBeLessThanOrEqual(14);
    const moved = applyProposals(picks, props, new Set(["p", "s"]));
    expect(moved[0]!.time).toBe(Math.round(T0 + p.shiftMs));
    expect(moved[1]!.time).toBe(T0 + 2000);
    expect(applyProposals(picks, props, new Set())[0]!.time).toBe(T0);
  });
});

describe("rotation", () => {
  const tr = (sid: string): SeismoTrack => ({ id: sid, sid, label: sid.slice(-3) });
  const Z = "FDSN:XX_ST1_00_H_H_Z";
  const N = "FDSN:XX_ST1_00_H_H_N";
  const E = "FDSN:XX_ST1_00_H_H_E";

  it("pairs both horizontals and swaps them for R and T once a back-azimuth is known", () => {
    const tracks = [tr(Z), tr(N), tr(E), tr("FDSN:XX_ST2_00_H_H_N")];
    const pairs = horizontalPairs(tracks);
    expect(pairs).toHaveLength(1);
    expect(pairs[0]).toMatchObject({ station: "ST1", z: Z });
    expect(rotateTracks(tracks, pairs, new Map())).toEqual(tracks);
    const out = rotateTracks(tracks, pairs, new Map([[pairs[0]!.base, 45]]));
    expect(out.map((t) => t.label)).toEqual(["H_Z", "H_R", "H_T", "H_N"]);
    expect(out[1]!.pickSid).toBe(N);
    expect(out[1]!.derive).toMatchObject({ kind: "rotate", component: "R", backAzimuth: 45 });
  });
});

describe("first motions", () => {
  const pos: StationPosition[] = [
    { network: "XX", code: "N", latitude: 0.05, longitude: 0, elevation_m: 0 },
    { network: "XX", code: "E", latitude: 0, longitude: 0.05, elevation_m: 0 },
  ];
  it("places marked P picks at azimuth and takeoff, counting uncertain and unplaced ones", () => {
    const src = { latitude: 0, longitude: 0, depthKm: 5, fromOrigin: true };
    const r = firstMotions(
      [pick("a", "FDSN:XX_N_00_H_H_Z", "P", T0, "up"), pick("b", "FDSN:XX_E_00_H_H_Z", "P", T0, "down"), pick("c", "FDSN:XX_E_00_H_H_Z", "P", T0, "uncertain"), pick("d", "FDSN:XX_Q_00_H_H_Z", "P", T0, "up"), pick("e", "FDSN:XX_N_00_H_H_Z", "S", T0, "up")],
      src,
      pos,
      [],
    );
    expect(r.uncertain).toBe(1);
    expect(r.unplaced).toEqual(["FDSN:XX_Q_00_H_H_Z"]);
    expect(r.rows.map((x) => [x.id, x.polarity, Math.round(x.azimuth)])).toEqual([
      ["a", 1, 0],
      ["b", -1, 90],
    ]);
    expect(r.rows[0]!.takeoff).toBeGreaterThan(90);
    expect(geometry(src, positionOf("FDSN:XX_N_00_H_H_Z", pos)!).backAzimuth).toBeCloseTo(180, 0);
  });
});

describe("filter bank", () => {
  it("log-spaces bands from SSAM, parses the analyst's own and frames the event", () => {
    expect(logBands(1, 16, 4)).toEqual([[1, 2], [2, 4], [4, 8], [8, 16]]);
    expect(logBands(1, 100, 2, 20).at(-1)![1]).toBeLessThanOrEqual(9);
    expect(defaultBands(null)).toHaveLength(6);
    expect(defaultBands(vol({ spectral: { ssam: { low_hz: 0.5, high_hz: 16, bands: 12 } } }))).toHaveLength(4);
    expect(parseBands("1-2, 2–4;4-8")).toEqual([[1, 2], [2, 4], [4, 8]]);
    expect(parseBands("1-2, x")).toBeNull();
    expect(parseBands("4-2")).toBeNull();
    expect(formatBands([[0.5, 1]])).toBe("0.5-1");
    expect(bankRange({ window: { start: 100_000, end: 110_000 }, focus: null })).toEqual({ t0: 95_000, t1: 115_000 });
    expect(bankRange({ window: null, focus: null })).toBeNull();
  });
});
