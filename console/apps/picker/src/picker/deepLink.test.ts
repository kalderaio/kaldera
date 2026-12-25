import { describe, expect, it } from "vitest";
import type { EventType } from "../api";
import { linkedTypeFor, paddedWindow, parsePickerLink } from "./deepLink";

const TYPES: EventType[] = [
  { code: "TA", name_en: "Type A", name_id: "Jenis A", color: "#d6336c", observation: "", sort: 1, active: true },
  { code: "OLD", name_en: "Old", name_id: "Lama", color: "#495057", observation: "", sort: 9, active: false },
];
const p = (q: string) => parsePickerLink(new URLSearchParams(q));

describe("parsePickerLink", () => {
  it("reads a window with channels, the spectrogram and a type", () => {
    const l = p("start=2026-12-18T02:00:00Z&end=2026-12-18T02:00:40Z&channels=FDSN:XX_ST01__H_H_Z,bad,FDSN:XX_ST01__H_H_Z&spec=1&type=TA");
    expect(l.window).toEqual({ start: Date.parse("2026-12-18T02:00:00Z"), end: Date.parse("2026-12-18T02:00:40Z") });
    expect(l.channels).toEqual(["FDSN:XX_ST01__H_H_Z"]);
    expect(l.spec).toBe(true);
    expect(l.type).toBe("TA");
    expect(l.event).toBeNull();
  });
  it("ignores reversed, malformed and too long windows", () => {
    expect(p("start=2026-12-18T02:00:00Z&end=2026-12-18T01:00:00Z").window).toBeNull();
    expect(p("start=yesterday&end=2026-12-18T01:00:00Z").window).toBeNull();
    expect(p("start=2026-12-17T00:00:00Z&end=2026-12-18T01:00:00Z").window).toBeNull();
    expect(p("").spec).toBeNull();
    expect(p("spec=0").spec).toBe(false);
  });
  it("pads a linked window like an opened event", () => {
    expect(paddedWindow({ start: 100_000, end: 110_000 })).toEqual({ start: 70_000, end: 140_000 });
  });
});

describe("linkedTypeFor", () => {
  const draft = { id: "e1", type: "OLD" };
  it("preselects an active type in the linked event's draft", () => {
    expect(linkedTypeFor({ type: "TA", event: "e1" }, draft, TYPES, false)).toBe("TA");
  });
  it("never for another event, an inactive or unknown code, a read-only draft or a type already set", () => {
    expect(linkedTypeFor({ type: "TA", event: "e2" }, draft, TYPES, false)).toBeNull();
    expect(linkedTypeFor({ type: "OLD", event: "e1" }, { id: "e1", type: "" }, TYPES, false)).toBeNull();
    expect(linkedTypeFor({ type: "ZZ", event: "e1" }, draft, TYPES, false)).toBeNull();
    expect(linkedTypeFor({ type: "TA", event: "e1" }, draft, TYPES, true)).toBeNull();
    expect(linkedTypeFor({ type: "TA", event: "e1" }, { id: "e1", type: "TA" }, TYPES, false)).toBeNull();
  });
  it("for a window, only a new draft", () => {
    expect(linkedTypeFor({ type: "TA", event: null }, { id: null, type: "" }, TYPES, false)).toBe("TA");
    expect(linkedTypeFor({ type: "TA", event: null }, draft, TYPES, false)).toBeNull();
  });
});
