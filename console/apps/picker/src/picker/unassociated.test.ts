import { describe, expect, it } from "vitest";
import type { SeismoTrack } from "@openkaldera/wavecharts";
import { eventSchema, pickSchema } from "../api";
import { kindOf, magnitudeBasis, momentTensors, originHistory, originNames } from "../events/eventModel";
import { buildInput } from "./useDraft";
import { adoptIds, candidatesOf, pickInput, takePick } from "./unassociated";

const S1 = "FDSN:XX_ST01_00_H_H_Z";
const S2 = "FDSN:XX_ST02_00_H_H_Z";
const tracks: SeismoTrack[] = [
  { id: S1, sid: S1, label: "ST01 HHZ" },
  { id: S2, sid: S2, label: "ST02 HHZ" },
];
const pick = (over: Record<string, unknown>) =>
  pickSchema.parse({ id: "p1", sid: S1, phase: "P", time: "2026-12-01T00:00:01.234567Z", mode: "automatic", method: "phasenet-instance-v1", uncertainty_s: 0.05, probability: 0.9, onset: "impulsive", polarity: "up", ...over });

describe("unassociated picks", () => {
  it("lists the P and S picks on shown streams that the draft has not taken", () => {
    const list = [pick({}), pick({ id: "p2", phase: "end" }), pick({ id: "p3", sid: "FDSN:XX_ST09_00_H_H_Z" }), pick({ id: "p4", sid: S2, phase: "S" })];
    expect(candidatesOf(list, [], tracks).map((p) => p.id)).toEqual(["p1", "p4"]);
    const taken = takePick([], list[0]!, tracks)!;
    expect(candidatesOf(list, taken, tracks).map((p) => p.id)).toEqual(["p4"]);
  });

  it("takes a pick in with its id, replacing the same phase on its track", () => {
    const draft = [{ id: "x", trackId: S1, sid: S1, phase: "P" as const, time: 0 }, { id: "y", trackId: S1, sid: S1, phase: "S" as const, time: 5 }];
    const next = takePick(draft, pick({}), tracks)!;
    expect(next.map((p) => p.id)).toEqual(["y", "pick:p1"]);
    expect(next[1]).toMatchObject({ ref: "p1", phase: "P", polarity: "up", time: Date.parse("2026-12-01T00:00:01.234Z") });
    expect(takePick(draft, pick({ sid: "FDSN:XX_ST09_00_H_H_Z" }), tracks)).toBeNull();
  });

  it("sends an untouched stored pick back as it was, with its id", () => {
    const p = pick({});
    const [taken] = takePick([], p, tracks)!.slice(-1);
    expect(pickInput(taken!, [p])).toEqual({ id: "p1", sid: S1, phase: "P", time: p.time, mode: "automatic", polarity: "up", onset: "impulsive", uncertainty_s: 0.05, probability: 0.9, method: "phasenet-instance-v1" });
  });

  it("sends a moved pick with its id and the new time, as the analyst's", () => {
    const p = pick({});
    const [taken] = takePick([], p, tracks)!;
    const moved = pickInput({ ...taken!, time: taken!.time + 120 }, [p]);
    expect(moved).toMatchObject({ id: "p1", mode: "manual", time: new Date(taken!.time + 120).toISOString() });
    expect(moved.uncertainty_s).toBeUndefined();
    expect(pickInput({ ...taken!, polarity: "down" }, [p])).toMatchObject({ id: "p1", mode: "manual", polarity: "down" });
  });

  it("adopts the ids the catalogue stored the picks under", () => {
    const draft = [{ id: "n", trackId: S1, sid: S1, phase: "P" as const, time: Date.parse("2026-12-01T00:00:01.234Z") }];
    const next = adoptIds(draft, [pick({ id: "s1", mode: "manual" })]);
    expect(next[0]!.ref).toBe("s1");
    expect(adoptIds(next, [pick({ id: "s1" })])[0]).toBe(next[0]);
  });

  it("sends a new pick without an id", () => {
    expect(pickInput({ id: "n", trackId: S1, sid: S1, phase: "S", time: 1000 }, [])).toEqual({ sid: S1, phase: "S", time: "1970-01-01T00:00:01.000Z", mode: "manual" });
  });

  it("saves the draft's pulled picks with their ids", () => {
    const p = pick({});
    const picks = takePick([], p, tracks)!;
    const input = buildInput({ id: null, version: null, server: null, start: 0, end: 1000, type: "VA", status: "confirmed", certainty: "known", note: "", firstStation: "", picks, pulled: [p] }, "v", tracks);
    expect(input.picks[0]).toMatchObject({ id: "p1", time: p.time });
  });
});

const event = (over: Record<string, unknown> = {}) =>
  eventSchema.parse({
    id: "e1", volcano: "v", time: "2026-11-28T00:00:00Z", duration_s: 10, type: "VA", evaluation_mode: "manual", evaluation_status: "confirmed",
    created_at: "2026-11-28T00:00:00Z", updated_at: "2026-11-28T00:00:00Z", version: 3, ...over,
  });
const origin = (id: string, created: string, over: Record<string, unknown> = {}) => ({ id, time: "2026-11-28T00:00:00Z", latitude: -7.5, longitude: 100.4, depth_km: 2, method: "nonlinloc-x-v1", created_at: created, ...over });

describe("origin history and magnitudes", () => {
  const o1 = origin("o1", "2026-11-28T00:01:00Z", { evaluation_mode: "automatic" });
  const o2 = origin("o2", "2026-11-28T00:05:00Z", { kind: "manual", evaluation_mode: "manual" });
  const o3 = origin("o3", "2026-11-28T00:09:00Z", { method: "growclust-x-v1" });

  it("puts the preferred first, then the newest, and names them by age", () => {
    const e = event({ origins: [o1, o2, o3], preferred_origin_id: "o2" });
    expect(originHistory(e).map((o) => o.id)).toEqual(["o2", "o3", "o1"]);
    expect(originNames(e.origins).get("o1")).toBe("O1");
    expect(originNames(e.origins).get("o3")).toBe("O3");
  });

  it("reads the kind as recorded, else from the method", () => {
    const e = event({ origins: [o1, o2, o3] });
    expect(e.origins.map(kindOf)).toEqual(["absolute", "manual", "relocated"]);
  });

  it("says when the analyst's magnitudes are on an older origin", () => {
    const manual = { type: "ML", value: 1.2, evaluation_mode: "manual", origin_id: "o1" };
    const stale = magnitudeBasis(event({ origins: [o1, o2], preferred_origin_id: "o2", magnitudes: [manual], magnitude_origin_id: "o1" }));
    expect(stale).toEqual({ analystOrigin: "o1", analystStale: true, preferredStale: true });
    const fresh = magnitudeBasis(event({ origins: [o1, o2], preferred_origin_id: "o2", magnitudes: [manual, { ...manual, origin_id: "o2" }], magnitude_origin_id: "o2" }));
    expect(fresh).toEqual({ analystOrigin: "o2", analystStale: false, preferredStale: false });
    expect(magnitudeBasis(event({ origins: [o1], preferred_origin_id: "o1" })).analystStale).toBe(false);
  });

  it("lists moment tensors preferred first", () => {
    const mt = (id: string, created: string) => ({
      id, tensor: { mrr: 1, mtt: -1, mpp: 0, mrt: 0, mrp: 0, mtp: 0 }, scalar_moment_nm: 1e13, mw: 2.6, double_couple: 1, clvd: 0, iso: 0,
      nodal_plane_1: { strike: 0, dip: 45, rake: 90 }, nodal_plane_2: { strike: 180, dip: 45, rake: 90 }, created_at: created,
    });
    const e = event({ moment_tensors: [mt("a", "2026-11-28T01:00:00Z"), mt("b", "2026-11-28T02:00:00Z"), mt("c", "2026-11-28T00:30:00Z")], preferred_moment_tensor_id: "c" });
    expect(momentTensors(e).map((m) => m.id)).toEqual(["c", "b", "a"]);
  });
});
