/** Responses in the live service's recordings shapes: ST01 records its clip camera, an NVR at a post is offline. */
export const CLIP_SID = "FDSN:XX_ST01_CV_Y_V_V";
export const NVR_SID = "FDSN:XX_POS1_CV_Y_V_V";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });

export function buffers(now: number) {
  return {
    stations: [
      {
        station_id: "ST01",
        online: true,
        last_seen: iso(now - 30_000),
        recordings: [
          {
            sid: CLIP_SID,
            source: "agent",
            oldest: iso(now - 3 * DAY),
            newest: iso(now - 60_000),
            files: 820,
            bytes: 41_000_000_000,
            spans: [
              { from: iso(now - 3 * DAY), to: iso(now - 2 * DAY - 5 * HOUR) },
              { from: iso(now - 2 * DAY - 2 * HOUR), to: iso(now - 20 * HOUR) },
              { from: iso(now - 19 * HOUR), to: iso(now - 60_000) },
            ],
            state: "recording",
            detail: "",
          },
        ],
      },
      {
        station_id: "POS1",
        online: false,
        last_seen: iso(now - 5 * HOUR),
        recordings: [
          { sid: NVR_SID, source: "nvr", oldest: iso(now - 7 * DAY), newest: iso(now - 5 * HOUR), files: 0, bytes: 0, spans: [{ from: iso(now - 7 * DAY), to: iso(now - 5 * HOUR) }], state: "failed", detail: "NVR login refused (HTTP 401)" },
        ],
      },
    ],
  };
}

export function clips(now: number) {
  const base = { sid: CLIP_SID, station_id: "ST01", keep: false, detail: "", files: 0, sent: 0, bytes: 0 };
  return {
    clips: [
      { ...base, id: "c-4", from: iso(now - 10 * 60_000), to: iso(now + 5 * 60_000), reason: "manual", ref: "", title: "Glow on the north flank", requested_by: "user:ana@kaldera.local", requested_at: iso(now - 9 * 60_000), state: "waiting", updated_at: iso(now - 9 * 60_000) },
      { ...base, id: "c-3", from: iso(now - 2 * HOUR), to: iso(now - 2 * HOUR + 5 * 60_000), reason: "event", ref: "ev-2026-0042", title: "VT M2.4", keep: true, requested_by: "rule:rule-vt", requested_at: iso(now - 2 * HOUR + 6 * 60_000), state: "uploading", files: 5, sent: 3, bytes: 180_000_000, updated_at: iso(now - 60_000) },
      { ...base, id: "c-2", from: iso(now - 20 * HOUR), to: iso(now - 20 * HOUR + 4 * 60_000), reason: "alarm", ref: "al-17", title: "Lahar warning at Kali Gamma", keep: true, requested_by: "rule:rule-lahar", requested_at: iso(now - 20 * HOUR + 5 * 60_000), state: "done", files: 4, sent: 4, bytes: 240_000_000, updated_at: iso(now - 19 * HOUR) },
      { ...base, id: "c-1", from: iso(now - 2 * DAY - 4 * HOUR), to: iso(now - 2 * DAY - 4 * HOUR + 10 * 60_000), reason: "manual", ref: "", title: "", requested_by: "user:budi@kaldera.local", requested_at: iso(now - DAY), state: "missing", state_reason: "aged_out", detail: "the window has aged out of the buffer", updated_at: iso(now - DAY) },
      { ...base, sid: NVR_SID, station_id: "POS1", id: "c-0", from: iso(now - 6 * HOUR), to: iso(now - 6 * HOUR + 5 * 60_000), reason: "manual", ref: "", title: "", requested_by: "user:ana@kaldera.local", requested_at: iso(now - 5.5 * HOUR), state: "queued", updated_at: iso(now - 5.5 * HOUR) },
    ],
  };
}

export const retention = () => ({
  defaults: {
    classes: { still: { cold_after_days: 30, delete_after_days: 365 }, clip: { cold_after_days: 7, delete_after_days: 90 }, event: { cold_after_days: 30, delete_after_days: 0 } },
    delete_delay_days: 3,
    capacity_bytes: 4_000_000_000_000,
  },
  overrides: [{ sid: "FDSN:XX_ST01_CT_Y_I_T", cold_after_days: null, delete_after_days: 30, updated_by: "user:admin@kaldera.local", updated_at: iso(Date.UTC(2026, 11, 1)) }],
});

export const rules = () => ({
  rules: [
    { id: "rule-vt", enabled: true, volcano: "volcano1", sids: [CLIP_SID], source: "seismic", event_types: ["VT", "MP"], min_magnitude: 2, alarm_sources: [], min_severity: "", pre_seconds: 60, post_seconds: 240, keep: true },
    { id: "rule-lahar", enabled: false, volcano: "volcano1", sids: [CLIP_SID, NVR_SID], source: "alarm", event_types: [], min_magnitude: null, alarm_sources: ["lahar"], min_severity: "high", pre_seconds: 120, post_seconds: 600, keep: true },
  ],
  updated_by: "user:admin@kaldera.local",
  updated_at: iso(Date.UTC(2026, 11, 10)),
});

export function deletions(now: number, state: string) {
  const all = [
    { id: "d-1", sid: CLIP_SID, sha256: "a".repeat(64), start: iso(now - 91 * DAY), size: 52_000_000, class: "clip", action: "delete", state: "pending", due_at: iso(now + 2 * DAY), decided_at: iso(now - DAY), done_at: null, by: "retention", reason: "older than 90 days" },
    { id: "d-2", sid: "FDSN:XX_ST01_CM_Y_I_V", sha256: "b".repeat(64), start: iso(now - 31 * DAY), size: 30_000, class: "still", action: "cold", state: "pending", due_at: iso(now + DAY), decided_at: iso(now - 2 * DAY), done_at: null, by: "retention", reason: "older than 30 days" },
    { id: "d-3", sid: CLIP_SID, sha256: "c".repeat(64), start: iso(now - 95 * DAY), size: 48_000_000, class: "clip", action: "delete", state: "done", due_at: iso(now - 2 * DAY), decided_at: iso(now - 5 * DAY), done_at: iso(now - 2 * DAY), by: "retention", reason: "older than 90 days" },
    { id: "d-4", sid: CLIP_SID, sha256: "d".repeat(64), start: iso(now - 93 * DAY), size: 50_000_000, class: "clip", action: "delete", state: "kept", due_at: iso(now - DAY), decided_at: iso(now - DAY), done_at: null, by: "retention", reason: "overlaps a kept clip" },
  ];
  return { deletions: state === "all" ? all : all.filter((d) => d.state === state) };
}

/** The platform's stores: the segment store on a 2 TB disk with 1.2 TB free. */
export const storage = (now: number) => ({
  at: iso(now - 120_000),
  interval_seconds: 300,
  stores: [
    { id: "archive", configured: true, bytes: 600_000_000_000, items: 1000, growth_per_day: 2_000_000_000, disk: null, by_day: [], parts: [] },
    { id: "segments", configured: true, bytes: 700_000_000_000, items: 50_000, growth_per_day: 3_000_000_000, disk: { name: "/data/segments", free: 1_200_000_000_000, total: 2_000_000_000_000 }, by_day: [], parts: [] },
    { id: "postgres", configured: true, bytes: 20_000_000_000, items: 0, growth_per_day: null, disk: null, by_day: [], parts: [] },
  ],
});

export function recordingsApi(url: string, now = Date.now()): Response | null {
  const [path, query = ""] = url.split("?") as [string, string?];
  const q = new URLSearchParams(query);
  if (path === "/api/health/v1/storage") return json(storage(now));
  if (!path.startsWith("/api/live/v1/recordings/")) return null;
  const rest = path.slice("/api/live/v1/recordings/".length);
  if (rest === "buffers") return json(buffers(now));
  if (rest === "clips") {
    const from = Date.parse(q.get("from") ?? "") || -Infinity;
    const to = Date.parse(q.get("to") ?? "") || Infinity;
    return json({ clips: clips(now).clips.filter((c) => Date.parse(c.to) > from && Date.parse(c.from) < to) });
  }
  if (rest === "retention") return json(retention());
  if (rest === "rules") return json(rules());
  if (rest === "deletions") return json(deletions(now, q.get("state") ?? "pending"));
  return json({ error: "not found" }, 404);
}
