import { describe, expect, it } from "vitest";
import type { StreamInfo } from "@openkaldera/sdk";
import { linkedStation } from "./deepLink";
import { MAX_RANGE_S, parseRange, stationStreams } from "./spectral";

const rs = (network: string, station: string): StreamInfo => ({ sid: `FDSN:${network}_${station}_RS_U_X_Z`, network, station, location: "RS", channel: "UXZ", kind: "scalar", sample_rate: 1 / 60, sensor: "" });
const STATIONS = stationStreams([rs("XX", "S01"), rs("XX", "S02"), rs("YY", "S03")]);
const pick = (q: string) => linkedStation(STATIONS, new URLSearchParams(q))?.station ?? null;

describe("rsam deep links", () => {
  it("picks the station by code, else by the station of an FDSN source id", () => {
    expect(pick("station=S02")).toBe("S02");
    expect(pick("sid=FDSN:YY_S03_00_H_H_Z")).toBe("S03");
    expect(pick("station=S01&sid=FDSN:YY_S03_00_H_H_Z")).toBe("S01");
    expect(pick("station=NOPE&sid=FDSN:XX_S02_RS_U_X_Z")).toBe("S02");
  });

  it("knows no station for an unknown code, a foreign network or a malformed sid", () => {
    expect(pick("")).toBeNull();
    expect(pick("station=NOPE")).toBeNull();
    expect(pick("sid=FDSN:ZZ_S01_00_H_H_Z")).toBeNull();
    expect(pick("sid=XX.S01..HHZ")).toBeNull();
  });

  it("reads RFC 3339 windows, ignores bad ones and cuts long ones to the archive's limit", () => {
    expect(parseRange(new URLSearchParams("start=2026-11-01T07:00:00%2B07:00&end=2026-11-01T12:00:00Z"))).toEqual({ kind: "custom", start: 1793491200, end: 1793534400 });
    expect(parseRange(new URLSearchParams("start=yesterday&end=2026-11-01T00:00:00Z")).kind).toBe("preset");
    expect(parseRange(new URLSearchParams("start=2026-11-01T00:00:00Z&end=2026-11-01T00:00:00Z")).kind).toBe("preset");
    expect(parseRange(new URLSearchParams("start=2026-01-01T00:00:00Z&end=2026-11-01T00:00:00Z"))).toEqual({ kind: "custom", start: 1793491200 - MAX_RANGE_S, end: 1793491200 });
  });
});
