import { describe, expect, it } from "vitest";
import { parseMinutes, parseSoh, qcReportSchema } from "./qc";

describe("state of health", () => {
  it("reads QC minutes as the API sends them: RFC 3339 minutes, and flat as 0 or 1", () => {
    const rows = parseMinutes('{"sid":"FDSN:XX_ST01_00_H_H_Z","minute":"2026-11-27T21:22:00Z","expected":6000,"samples":6000,"rms":170330.5,"flat":0}\n{"sid":"x","minute":"2026-11-27T21:21:00Z","expected":6000,"samples":10,"flat":1}');
    expect(rows.map((r) => [r.minute, r.flat])).toEqual([["2026-11-27T21:21:00Z", true], ["2026-11-27T21:22:00Z", false]]);
  });
  it("parses NDJSON history with either mass-position field, oldest first, skipping bad lines", () => {
    const text = [
      '{"station":"XX_ST01","at":"2026-11-27T21:11:12.000000Z","battery_v":12.7,"temperature_c":26.5,"mass_pos":{"E":2.1,"N":0,"Z":-4}}',
      '{"station":"XX_ST01","at":"2026-11-27T21:11:02Z","battery_v":12.8,"mass_position_pct":{"Z":1}}',
      '{"station":"XX_ST01","at":"nope"}',
      '{"station":"XX_ST01","at":"2026-11-27T21:11:22',
    ].join("\n");
    const rows = parseSoh(text);
    expect(rows.map((r) => r.battery_v)).toEqual([12.8, 12.7]);
    expect(rows[0]!.temperature_c).toBeNull();
    expect(rows[1]!.mass).toEqual({ E: 2.1, N: 0, Z: -4 });
  });
  it("accepts a QC report with or without SOH", () => {
    expect(qcReportSchema.parse({ streams: [], gps: [] }).soh).toEqual([]);
    expect(qcReportSchema.parse({ streams: [], gps: [] }).limits).toBeNull();
    const r = qcReportSchema.parse({ streams: [], gps: [], soh: [{ station: "XX_ST01", at: "2026-11-27T22:09:56Z", battery_v: 11.3, mass_position_pct: { Z: -4 }, flags: [{ kind: "battery-low", severity: "fault", since: "2026-11-27T22:00:00Z" }] }] });
    expect(r.soh[0]!.temperature_c).toBeNull();
    expect(r.soh[0]!.flags[0]!.detail).toBe("");
  });
});
