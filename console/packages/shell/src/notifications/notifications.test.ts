import { describe, expect, it } from "vitest";
import type { ActivityAlert, StationRow, TrackedIncident } from "@openkaldera/sdk";
import { badge, buildFeed, dismiss, fromAlarms, formatMeasure, fromAlerts, fromApps, fromIncidents, fromStations, isUnread, loadRead, markAllRead, markRead, newSince, readKey, saveRead, visible, wantsDesktop, EMPTY_READ, type FeedItem, type Texts } from ".";

const tx: Texts = {
  alertDetail: (v) => `${v.value}/${v.threshold} in ${v.window} at ${v.volcano}`,
  incidentTitle: (v) => `${v.kind} ${v.id}`,
  incidentDetail: (v) => `${v.reason} (${v.impacted})`,
  stationOffline: "offline",
  stationBacklog: (s) => `backlog ${s}`,
  alarmRaised: (team) => `paged ${team}`,
  alarmAcknowledged: (team) => `acked ${team}`,
};

const alert = (o: Partial<ActivityAlert> = {}): ActivityAlert => ({
  id: "a1",
  volcano: "volcano1",
  rule_id: "vt-swarm",
  name: "//events.openkaldera.org/alerts/a1",
  display_name: "VT swarm",
  severity: "warning",
  measure: "count",
  types: ["VTA"],
  window_s: 3600,
  threshold: 5,
  state: "firing",
  started_at: "2026-11-28T03:00:00Z",
  updated_at: "2026-11-28T03:00:00Z",
  resolved_at: null,
  value: 7,
  peak: 7,
  acknowledged_by: "",
  acknowledged_at: null,
  ...o,
});

const incident = (layer: string, key = "k1"): TrackedIncident => ({
  key,
  root: { id: "ST01", kind: "station", layer },
  reason: "no heartbeat",
  evidence: [],
  impacted: [{ id: "s1", kind: "stream", layer: "streams" }, { id: "s2", kind: "stream", layer: "streams" }],
  owner: "field",
  opened_at: "2026-11-28T02:00:00Z",
  last_seen: "2026-11-28T03:00:00Z",
  resolved_at: null,
});

const station = (id: string, status: StationRow["status"], pending = 0): StationRow => ({
  station_id: id,
  name: "",
  status,
  last_seen: "2026-11-28T01:00:00Z",
  pending_bytes: pending,
  agent_version: "",
  desired_version: 1,
  channels: [],
  sample_interval_ms: 1000,
});

describe("sources", () => {
  it("alarms: open and not shelved only, priority to severity, a stable id and the alarm's page", () => {
    const base = { title: "Lahar flow: gamma", raised_at: "2026-11-28T03:00:00Z", team_name: "Duty", shelved: false };
    const items = fromAlarms(
      [
        { ...base, id: "al-1", severity: "critical", state: "raised" },
        { ...base, id: "al-2", severity: "high", state: "acknowledged" },
        { ...base, id: "al-3", severity: "medium", state: "raised", shelved: true },
        { ...base, id: "al-4", severity: "low", state: "resolved" },
      ],
      tx,
    );
    expect(items.map((x) => [x.id, x.severity, x.detail, x.href])).toEqual([
      ["alarm:al-1", "critical", "paged Duty", "/alarms/a/al-1"],
      ["alarm:al-2", "error", "acked Duty", "/alarms/a/al-2"],
    ]);
    expect(items.every((x) => x.source === "alarm" && wantsDesktop(x))).toBe(true);
  });

  it("alerts: firing only, severity, the alerts page, readable values", () => {
    const items = fromAlerts([alert(), alert({ id: "a2", state: "resolved" }), alert({ id: "a3", severity: "critical", measure: "energy_j", value: 5.5e9, threshold: 5e9 })], tx);
    expect(items.map((x) => [x.id, x.severity, x.href])).toEqual([
      ["alert:a1", "warning", "/picker/alerts"],
      ["alert:a3", "critical", "/picker/alerts"],
    ]);
    expect(items[1]!.detail).toMatch(/^5.5 GJ\/5 GJ in 60 min.* at volcano1$/);
  });

  it("measures read as people read them", () => {
    expect(formatMeasure("count", 15)).toBe("15");
    expect(formatMeasure("energy_j", 1.2e8)).toBe("120 MJ");
    expect(formatMeasure("energy_j", 12)).toBe("12 J");
    expect(formatMeasure("magnitude_max", 2)).toBe("M 2.0");
  });

  it("incidents: open only, a fault, linked to the page that diagnoses the layer", () => {
    const items = fromIncidents([incident("field-infrastructure"), incident("data-services", "k2"), { ...incident("streams", "k3"), resolved_at: "2026-11-28T03:00:00Z" }], tx);
    expect(items.map((x) => [x.id, x.severity, x.href, x.title, x.detail])).toEqual([
      ["incident:k1", "error", "/stream-health", "station ST01", "no heartbeat (2)"],
      ["incident:k2", "error", "/services", "station ST01", "no heartbeat (2)"],
    ]);
  });

  it("stations: offline is a warning, a large backlog information, a healthy station nothing", () => {
    const items = fromStations([station("ST01", "offline"), station("ST02", "online", 50 * 1024 * 1024), station("ST03", "online", 10)], tx);
    expect(items.map((x) => [x.id, x.severity, x.href])).toEqual([
      ["station:ST01:offline", "warning", "/stations/ST01"],
      ["station:ST02:backlog", "info", "/stations/ST02"],
    ]);
  });

  it("app messages keep their type as severity", () => {
    expect(fromApps([{ id: "f1", type: "error", header: "Save failed", at: 5 }])[0]).toMatchObject({ id: "app:f1", severity: "error", title: "Save failed", source: "app" });
  });
});

const item = (id: string, at: number, severity: FeedItem["severity"] = "info", source: FeedItem["source"] = "app"): FeedItem => ({ id, source, severity, title: id, detail: "", at });

describe("feed and read state", () => {
  it("is worst first, then newest first, and items without a time last", () => {
    expect(buildFeed([[item("a", 1), item("b", 3)], [item("c", NaN), item("d", 2)]]).map((x) => x.id)).toEqual(["b", "d", "a", "c"]);
    expect(buildFeed([[item("old-critical", 1, "critical"), item("new-info", 9)], [item("fault", 5, "error")]]).map((x) => x.id)).toEqual(["old-critical", "fault", "new-info"]);
  });

  it("counts unread, turns the badge red for urgent ones, and marks read", () => {
    const feed = [item("a", 10, "critical", "alert"), item("b", 20), item("c", 30)];
    let s = EMPTY_READ;
    expect(badge(feed, s)).toEqual({ count: 3, urgent: true });
    s = markRead(s, "a");
    expect(isUnread(s, feed[0]!)).toBe(false);
    expect(badge(feed, s)).toEqual({ count: 2, urgent: false });
    s = { ...s, seenAt: markAllRead(feed, 25), read: [] };
    expect(s.seenAt).toBe(30); // a clock behind the newest item still covers it
    expect(badge(feed, s).count).toBe(0);
    expect(badge([...feed, item("d", 40)], s).count).toBe(1); // anything newer is unread again
  });

  it("dismissed items leave the list and the count", () => {
    const feed = [item("a", 1), item("b", 2)];
    const s = dismiss(EMPTY_READ, "a");
    expect(visible(feed, s).map((x) => x.id)).toEqual(["b"]);
    expect(badge(feed, s).count).toBe(1);
  });

  it("is stored per person, and survives bad storage", () => {
    const store = new Map<string, string>();
    const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
    saveRead("ana@x", { seenAt: 5, read: ["a"], dismissed: ["b"] }, storage);
    expect(loadRead("ana@x", storage)).toEqual({ seenAt: 5, read: ["a"], dismissed: ["b"] });
    expect(loadRead("budi@x", storage)).toEqual(EMPTY_READ);
    store.set(readKey("eve@x"), "{not json");
    expect(loadRead("eve@x", storage)).toEqual(EMPTY_READ);
  });
});

describe("desktop announcements", () => {
  it("the first feed is the baseline; afterwards only new items are announced", () => {
    const feed = [item("a", 1)];
    expect(newSince(null, feed)).toEqual([]);
    expect(newSince(new Set(["a"]), [...feed, item("b", 2)]).map((x) => x.id)).toEqual(["b"]);
  });

  it("only alerts at warning or worse, and incidents", () => {
    expect(wantsDesktop(item("a", 1, "critical", "alert"))).toBe(true);
    expect(wantsDesktop(item("a", 1, "info", "alert"))).toBe(false);
    expect(wantsDesktop(item("i", 1, "error", "incident"))).toBe(true);
    expect(wantsDesktop(item("s", 1, "warning", "station"))).toBe(false);
  });
});
