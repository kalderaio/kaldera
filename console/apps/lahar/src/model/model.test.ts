import { describe, expect, it } from "vitest";
import type { BroadcastTemplate } from "../api/broadcast";
import type { DownstreamPoint } from "../api/schemas";
import { frontNowKm, kmh } from "./flow";
import { along, chainageKm, distanceM, parseGeometry, type Coord } from "./geo";
import { idIntensity, rainClass, rolling, stormCumulative } from "./rain";
import { buildDraft, pickTemplate } from "./warning";

const LINE: Coord[] = [[100.4457, -7.5407], [100.4457, -7.5857], [100.4457, -7.6307]];

describe("rain", () => {
  it("classes intensities from dry to extreme", () => {
    expect([null, 0, 0.1, 4.9, 5, 12, 25, 80].map(rainClass)).toEqual([0, 0, 1, 1, 2, 3, 4, 5]);
  });

  it("rolls totals over a window and keeps gaps", () => {
    expect(rolling([1, 2, null, 4, 5], 2)).toEqual([1, 3, null, 4, 9]);
  });

  it("sums the current storm and resets after three dry hours", () => {
    const hourly = [0, 10, 5, 0, 0, 0, 2];
    expect(stormCumulative(hourly, 3600)).toEqual([0, 10, 15, 15, 15, 0, 2]);
  });

  it("evaluates the intensity-duration curve, flat below ten minutes", () => {
    expect(idIntensity({ a: 20, b: 0.5 }, 4)).toBeCloseTo(10);
    expect(idIntensity({ a: 20, b: 0.5 }, 0)).toBeCloseTo(idIntensity({ a: 20, b: 0.5 }, 1 / 6));
  });
});

describe("geometry", () => {
  it("measures a channel and places points along it", () => {
    expect(distanceM({ lon: 100.4457, lat: -7.5407 }, { lon: 100.4457, lat: -7.5857 }) / 1000).toBeCloseTo(5.0, 1);
    const p = along(LINE, 7.5);
    expect(p.lat).toBeCloseTo(-7.6082, 3);
    expect(along(LINE, 99)).toEqual({ lon: 100.4457, lat: -7.6307 });
    expect(chainageKm(LINE, { lon: 100.45, lat: -7.586 })).toBeCloseTo(5.0, 1);
  });

  it("reads GeoJSON lines and polygons and refuses the rest", () => {
    expect(parseGeometry(JSON.stringify({ type: "LineString", coordinates: LINE }), "LineString")).toEqual(LINE);
    const ring = [[0, 0], [1, 0], [1, 1], [0, 0]];
    expect(parseGeometry(JSON.stringify({ type: "Feature", geometry: { type: "Polygon", coordinates: [ring] } }), "Polygon")).toHaveLength(4);
    expect(parseGeometry("{", "LineString")).toBeNull();
    expect(parseGeometry(JSON.stringify({ type: "LineString", coordinates: [[0, 0]] }), "LineString")).toBeNull();
    expect(parseGeometry(JSON.stringify({ type: "LineString", coordinates: [[200, 0], [0, 0]] }), "LineString")).toBeNull();
  });
});

describe("flow front", () => {
  it("extrapolates the front from the first sighting", () => {
    const onset = Date.UTC(2026, 11, 5, 8, 0);
    const s = [{ distance_km: 4, onset: new Date(onset).toISOString() }, { distance_km: 7, onset: new Date(onset + 600_000).toISOString() }];
    expect(frontNowKm(s, 5, onset + 1_000_000)).toBeCloseTo(9);
    expect(frontNowKm(s, null, onset + 200_000)).toBeCloseTo(5);
    expect(frontNowKm([], 5, onset)).toBeNull();
    expect(kmh(5)).toBe(18);
  });
});

const tpl = (over: Partial<BroadcastTemplate>): BroadcastTemplate => ({
  id: "t1",
  display_name: "Evacuation",
  purpose: "evacuation",
  priority: "info",
  status: "approved",
  variables: [],
  variants: [{ language: "id", email_subject: "", email_body: "", whatsapp_body: "Banjir lahar di {{river}}, hindari {{road}} ({{date}} {{time}})", sms_body: "Lahar {{river}}", telegram_body: "" }],
  ...over,
});

describe("warning drafts", () => {
  it("picks the river's template, then one about lahars, then an evacuation template", () => {
    const evac = tpl({ id: "evac", variants: [{ language: "id", email_subject: "", email_body: "", whatsapp_body: "Evakuasi {{area}}", sms_body: "", telegram_body: "" }] });
    const lahar = tpl({ id: "lahar", purpose: "advisory", display_name: "Lahar warning" });
    const draft = tpl({ id: "draft", status: "draft", display_name: "Lahar draft" });
    expect(pickTemplate([evac, lahar], "evac")?.id).toBe("evac");
    expect(pickTemplate([evac, lahar], "gone")?.id).toBe("lahar");
    expect(pickTemplate([draft, evac], null)?.id).toBe("evac");
    expect(pickTemplate([draft], null)).toBeNull();
  });

  it("fills the template's variables and raises a flow to an emergency with CAP", () => {
    const points: DownstreamPoint[] = [
      { id: "p1", display_name: "Example bridge", kind: "bridge", distance_km: 9 } as DownstreamPoint,
      { id: "p2", display_name: "Desa Contoh", kind: "village", distance_km: 11 } as DownstreamPoint,
    ];
    const d = buildDraft(tpl({}), { river: "Kali Contoh", volcano: "Example", state: "flow", area: "Lower Kali Contoh", points, event: null, groups: ["g1"], now: new Date(Date.UTC(2026, 11, 5, 8, 0)), timeZone: "Asia/Jakarta", title: "Lahar", instruction: "Move away" });
    expect(d.priority).toBe("emergency");
    expect(d.variables).toMatchObject({ river: "Kali Contoh", road: "Example bridge" });
    expect(d.variables.time).toBe("15.00");
    expect(d.channels).toEqual(["whatsapp", "sms"]);
    expect(d.cap).toMatchObject({ event: "Lahar", urgency: "immediate", instruction: "Move away" });
    expect(d.audience.groups).toEqual(["g1"]);
    const watch = buildDraft(tpl({}), { river: "Kali Contoh", volcano: "Example", state: "watch", area: "x", points: [], event: null, groups: [], now: new Date(), timeZone: "UTC", title: "t", instruction: "" });
    expect(watch.cap).toBeNull();
    expect(watch.priority).toBe("info");
  });
});
