import { describe, expect, it } from "vitest";
import { ICAO_MINIMUM, due, looserThanIcao } from "./policy";
import { aftnOffending, blocking, cloudValue, emptyFields, psn, render, subject, validate, type NoticeFields } from "./vona";

const AT = Date.UTC(2026, 11, 5, 1, 30);
const H = 3_600_000;

function eruption(): NoticeFields {
  return {
    ...emptyFields("v"),
    volcano_name: "Test Volcano",
    volcano_number: "999999",
    area: "Testland",
    lat: -7.5407,
    lon: 100.4457,
    source_elev_m: 2930,
    current_code: "red",
    svo: "Test observatory",
    contacts: "duty officer ptel +62 812-0000-1234",
    activity: "eruption_ongoing",
    onset_kind: "time",
    onset_at: new Date(AT - 25 * 60_000).toISOString(),
    duration_kind: "ongoing_cons",
    cloud_kind: "height",
    cloud_height_m: 7500,
    cloud_unit: "FT",
    cloud_above: true,
    height_source: "webcam",
    movement: "SW",
    remarks: "ash column  above summit",
  };
}

describe("the notice text", () => {
  it("renders the same template as the service", () => {
    expect(render(eruption(), { dtg: "20261205/0130Z", number: "2026/7", previous_code: "orange" })).toBe(
      [
        "VONA",
        "DTG: 20261205/0130Z",
        "VOLCANO: TEST VOLCANO 999999",
        "PSN: S0732 E10027",
        "AREA: TESTLAND",
        "SOURCE ELEV: 2930M AMSL",
        "NOTICE NR: 2026/7",
        "CURRENT COLOUR CODE: RED",
        "PREVIOUS COLOUR CODE: ORANGE",
        "SVO: TEST OBSERVATORY",
        "ACT STS: ERUPTION ONGOING",
        "ONSET: 20261205/0105Z",
        "DUR: ONGOING CONS",
        "VA CLD HGT: ABV 25000FT AMSL",
        "HGT SOURCE: WEBCAM",
        "MOV: SW",
        "CTC: DUTY OFFICER PTEL +62 812-0000-1234",
        "RMK: ASH COLUMN ABOVE SUMMIT",
        "NXT NOTICE: A NEW VONA WILL BE ISSUED IF COND CHANGE SIGNIFICANTLY OR IF THE COLOUR CODE CHANGES",
      ].join("\n"),
    );
    expect(subject(eruption(), "2026/7")).toBe("VONA TEST VOLCANO 2026/7 RED");
  });

  it("rounds heights and positions as ICAO asks", () => {
    expect([cloudValue(7549, "M"), cloudValue(30, "M"), cloudValue(7500, "FT"), cloudValue(200, "FT"), cloudValue(7500, "KM")]).toEqual(["7500M", "100M", "25000FT", "700FT", "8KM"]);
    expect(psn(0.99999, -0.5)).toBe("N0100 W00030");
  });
});

describe("checks", () => {
  const codes = (f: NoticeFields, aftn = false) => validate(f, AT, { aftn }).map((p) => `${p.field}:${p.code}:${p.level}`);

  it("passes a complete eruption notice", () => {
    expect(blocking(validate(eruption(), AT))).toBe(false);
  });

  it("refuses an ash cloud without an eruption and an onset in the future", () => {
    const f = { ...eruption(), activity: "heightened_unrest" as const };
    expect(codes(f)).toContain("cloud_kind:cloudNeedsEruption:error");
    const g = { ...eruption(), onset_at: new Date(AT + H).toISOString() };
    expect(codes(g)).toContain("onset_at:onsetFuture:error");
  });

  it("warns about a cloud below the summit and characters AFTN cannot carry", () => {
    expect(codes({ ...eruption(), cloud_unit: "M", cloud_height_m: 2000 })).toContain("cloud_height_m:cloudBelowSummit:warning");
    expect(codes({ ...eruption(), remarks: "naïve" }, true)).toContain("remarks:aftnChars:warning");
    expect(aftnOffending("NAÏVE")).toEqual(["Ï"]);
  });
});

describe("re-issue policy", () => {
  const last = { sent_at: new Date(AT).toISOString(), current_code: "orange" as const, activity: "heightened_unrest" as const, next_kind: "conditional" as const, next_at: null };

  it("follows the ICAO minimum", () => {
    expect(due(last, ICAO_MINIMUM, AT + 24 * H)).toEqual({ state: "ok", due_at: new Date(AT + 7 * 24 * H).toISOString(), reason: "interval" });
    expect(due(last, ICAO_MINIMUM, AT + 6 * 24 * H + H).state).toBe("soon");
    expect(due(last, ICAO_MINIMUM, AT + 8 * 24 * H).state).toBe("overdue");
    expect(due({ ...last, current_code: "green" }, ICAO_MINIMUM, AT + 1000 * H)).toEqual({ state: "ok", due_at: null, reason: null });
    expect(due(null, ICAO_MINIMUM, AT).state).toBe("none");
  });

  it("is sooner during an eruption and when the last notice named a time", () => {
    const p = { ...ICAO_MINIMUM, eruption_hours: 6 };
    expect(due({ ...last, activity: "eruption_ongoing" }, p, AT + 7 * H)).toMatchObject({ state: "overdue", reason: "eruption" });
    expect(due({ ...last, next_kind: "by", next_at: new Date(AT + 4 * H).toISOString() }, ICAO_MINIMUM, AT + 3.5 * H)).toMatchObject({ state: "soon", reason: "next_by" });
  });

  it("names the codes a policy leaves less often than ICAO", () => {
    expect(looserThanIcao(ICAO_MINIMUM)).toEqual([]);
    expect(looserThanIcao({ ...ICAO_MINIMUM, orange_days: 10, red_hours: null })).toEqual(["orange", "red"]);
  });
});
