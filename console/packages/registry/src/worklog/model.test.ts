import { describe, expect, it } from "vitest";
import type { NetworkDocument } from "../schema";
import { assetMilestones, byDay, changeHistory, concernOptions, filterRecords, timeline, versionsOf, workRecords, type Entry } from "./model";

const ev = (id: string, over: Partial<Entry>): Entry =>
  ({ id, at: "2026-11-20T10:00:00Z", actor: "ana", object_type: "site", object_id: "post", kind: "note", summary: id, detail: "", attachment_ids: [], prev_hash: "", hash: "", ...over }) as Entry;

const doc = {
  sites: [
    { id: "post", kind: "post", display_name: "Pos" },
    { id: "room", kind: "room", display_name: "Radio room", parent_id: "post" },
  ],
  instruments: [{ id: "cam", site_id: "post", model: "Camera", serial: "C1" }],
  assets: [{ id: "ups", asset_tag: "AST-9", model: "UPS", site_id: "room" }],
  attachments: [{ id: "f1", filename: "roof.jpg" }],
  events: [
    ev("created", { kind: "created", at: "2026-01-01T00:00:00Z" }),
    ev("roof", { kind: "maintenance", work_type: "renovation", performed_at: "2026-11-01T08:00:00Z", attachment_ids: ["f1"], concerns: "room" }),
    ev("typo", { kind: "maintenance", summary: "Cleand lens", performed_at: "2026-11-15T08:00:00Z", at: "2026-11-15T08:30:00Z", concerns: "cam" }),
    ev("fixed", { kind: "maintenance", summary: "Cleaned lens", corrects: "typo", performed_at: "2026-11-15T08:00:00Z", at: "2026-11-15T09:00:00Z", concerns: "cam" }),
    ev("wrong", { kind: "visit", at: "2026-11-18T00:00:00Z" }),
    ev("wd", { kind: "withdrawn", summary: "Wrong post", corrects: "wrong", at: "2026-11-18T01:00:00Z" }),
    ev("upd", { kind: "updated", at: "2026-11-19T00:00:00Z" }),
  ],
} as unknown as NetworkDocument;

describe("work log", () => {
  it("lists work by when it was done, with corrections and withdrawals tied to what they replace", () => {
    const rs = workRecords(doc, "site", "post");
    expect(rs.map((r) => r.entry.id)).toEqual(["wrong", "fixed", "typo", "roof"]);
    expect(rs.find((r) => r.entry.id === "typo")!.correctedBy?.id).toBe("fixed");
    expect(rs.find((r) => r.entry.id === "fixed")!.corrects?.id).toBe("typo");
    expect(rs.find((r) => r.entry.id === "wrong")!.withdrawnBy?.summary).toBe("Wrong post");
    const roof = rs.find((r) => r.entry.id === "roof")!;
    expect([roof.concern?.label, roof.files.map((f) => f.filename)]).toEqual(["Radio room", ["roof.jpg"]]);
  });

  it("shows only records that still stand unless asked, and filters by kind and subject", () => {
    const rs = workRecords(doc, "site", "post");
    expect(filterRecords(rs, { kind: "", concern: "", showReplaced: false }).map((r) => r.entry.id)).toEqual(["fixed", "roof"]);
    expect(filterRecords(rs, { kind: "", concern: "cam", showReplaced: true }).map((r) => r.entry.id)).toEqual(["fixed", "typo"]);
    expect(filterRecords(rs, { kind: "visit", concern: "", showReplaced: true }).map((r) => r.entry.id)).toEqual(["wrong"]);
    expect(filterRecords(rs, { kind: "", concern: "place", showReplaced: true }).map((r) => r.entry.id)).toEqual(["wrong"]);
  });

  it("groups by day and keeps the system's changes apart", () => {
    expect(byDay(workRecords(doc, "site", "post")).map((g) => [g.day, g.records.length])).toEqual([["2026-11-18", 1], ["2026-11-15", 2], ["2026-11-01", 1]]);
    expect(changeHistory(doc, "site", "post").map((e) => e.id)).toEqual(["upd", "wd", "created"]);
  });

  it("offers the place's instruments, equipment in its rooms, and its rooms", () => {
    expect(concernOptions(doc, "post").map((c) => [c.group, c.label])).toEqual([["instrument", "Camera · C1"], ["asset", "AST-9 · UPS"], ["room", "Radio room"]]);
  });

  it("lists a record's versions oldest first, from any of them", () => {
    const rs = workRecords(doc, "site", "post");
    expect(versionsOf(rs, "fixed").map((r) => r.entry.id)).toEqual(["typo", "fixed"]);
    expect(versionsOf(rs, "typo").map((r) => r.entry.id)).toEqual(["typo", "fixed"]);
    expect(versionsOf(rs, "roof").map((r) => r.entry.id)).toEqual(["roof"]);
  });

});

describe("asset and place logs share records", () => {
  const d = {
    ...doc,
    sites: [...doc.sites, { id: "st01", kind: "station", display_name: "Summit", code: "ST01" }],
    events: [
      ...doc.events,
      ev("ups-created", { object_type: "asset", object_id: "ups", kind: "created", summary: "Asset AST-9 registered", at: "2026-10-01T00:00:00Z" }),
      ev("ups-in", { object_type: "asset", object_id: "ups", kind: "transition", summary: "Lifecycle in_stock → installed", site_id: "room", at: "2026-10-02T00:00:00Z" }),
      ev("ups-fan", { object_type: "asset", object_id: "ups", kind: "maintenance", work_type: "repair", summary: "Fan replaced", site_id: "room", at: "2026-11-10T00:00:00Z" }),
      ev("ups-shop", { object_type: "asset", object_id: "ups", kind: "maintenance", summary: "Battery tested at supplier", at: "2026-11-12T00:00:00Z" }),
      ev("post-ups", { kind: "maintenance", summary: "UPS dusted", concerns: "ups", at: "2026-11-11T00:00:00Z" }),
    ],
  } as unknown as NetworkDocument;

  it("puts work on equipment in the log of the place it was at", () => {
    const rs = workRecords(d, "site", "post");
    const fan = rs.find((r) => r.entry.id === "ups-fan")!;
    expect(fan.concern?.label).toBe("AST-9 · UPS");
    // Done away from any place: not in the post's log.
    expect(rs.some((r) => r.entry.id === "ups-shop")).toBe(false);
  });

  it("gathers an asset's own records and the place records that name it, with where each was done", () => {
    const rs = workRecords(d, "asset", "ups");
    expect(rs.map((r) => [r.entry.id, r.place?.label ?? null])).toEqual([
      ["ups-shop", ""],
      ["post-ups", "Pos"],
      ["ups-fan", "Radio room · Pos"],
    ]);
  });

  it("shows state changes as milestones on the same timeline", () => {
    const ms = assetMilestones(d, "ups");
    expect(ms.map((m) => [m.to, m.place?.label ?? null])).toEqual([["installed", "Radio room · Pos"], ["created", null]]);
    const days = timeline(workRecords(d, "asset", "ups"), ms);
    expect(days.at(-1)!.items.map((i) => i.type)).toEqual(["milestone"]);
    expect(days[0]!.day).toBe("2026-11-12");
  });
});
