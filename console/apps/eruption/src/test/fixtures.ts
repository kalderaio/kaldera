/** Answers of every service the page reads, by path, for a quiet volcano, one that may be erupting, and one that is. */
import type { Eruption } from "../api";

export type Scene = "quiet" | "proposed" | "erupting";
export const ERUPTION_ID = "0197aaaa-0000-7000-8000-000000000001";
export const ALERT_ID = "0197aaaa-0000-7000-8000-0000000000a1";
const MIN = 60_000;

export function eruption(now: number, over: Partial<Eruption> = {}): Eruption {
  const at = (m: number) => new Date(now - m * MIN).toISOString();
  return {
    id: ERUPTION_ID, status: "declared", version: 1, began_at: at(42), ended_at: null, note: "Glow and booming from the west post", alert_id: ALERT_ID, began_by: "ana@kaldera.local", ended_by: "",
    created_at: at(39), transitions: [{ at: at(39), transition: "declare", actor: "ana@kaldera.local", comment: "Glow and booming from the west post" }], ...over,
  };
}

export function answers(scene: Scene, now: number): Record<string, unknown> {
  const at = (m: number) => new Date(now - m * MIN).toISOString();
  const on = scene === "erupting";
  const hour = Math.floor(now / (60 * MIN)) * 60 * MIN;
  const alert = {
    id: ALERT_ID, volcano: "volcano1", rule_id: "r1", name: "", display_name: "Many shallow earthquakes in ten minutes", severity: "critical", measure: "count", types: ["VTB"], window_s: 600, threshold: 20,
    state: "firing", started_at: at(12), updated_at: at(3), resolved_at: null, value: 31, peak: 34, acknowledged_by: "", acknowledged_at: null,
  };
  const past = eruption(now, { id: "0197aaaa-0000-7000-8000-000000000002", began_at: at(60 * 24 * 40), ended_at: at(60 * 24 * 38), ended_by: "budi@kaldera.local", created_at: at(60 * 24 * 40), transitions: [] });
  const alarm = (id: string, source: string, severity: string, title: string, state: string, m: number) => ({ id, source, severity, title, subject: { kind: "volcano", id: "volcano1" }, state, shelved: false, raised_at: at(m), acknowledged_by: state === "acknowledged" ? "budi@kaldera.local" : "" });
  return {
    "/api/events/v1/volcanoes": { volcanoes: [{ id: "volcano1", display_name: "Volcano 1", timezone: "Asia/Jakarta" }] },
    "/api/events/v1/eruptions": { current: on ? eruption(now) : null, eruptions: on ? [eruption(now), past] : [past], proposals: scene === "proposed" ? [alert] : [] },
    "/api/events/v1/eruption-notes": { notes: on ? [{ id: "note-1", at: at(9), kind: "decided", text: "Two people stay in the office tonight", author: "ana@kaldera.local" }, { id: "note-2", at: at(20), kind: "seen", text: "Ash on the windscreen at the west post", author: "budi@kaldera.local" }] : [] },
    "/api/events/v1/activity-levels": {
      current: { volcano: "volcano1", level: on ? "awas" : "waspada", since: at(on ? 30 : 60 * 24 * 38), by: "ana@kaldera.local", assessment: "a1" },
      history: on ? [{ id: 9, level: "awas", previous: "siaga", at: at(30), by: "ana@kaldera.local", assessment: "a1" }] : [],
    },
    "/api/events/v1/assessments": { assessments: [{ id: "a1", published_at: at(on ? 300 : 60 * 24) }] },
    "/api/events/v1/seismicity": { bins: [6, 5, 4, 3, 2, 1, 0].map((h) => new Date(hour - h * 60 * MIN).toISOString()), total: { counts: on ? [2, 3, 2, 6, 14, 31, 22] : [1, 0, 2, 0, 1, 0, 0] } },
    "/api/alarms/v1/alarms": {
      alarms: on
        ? [
            alarm("al-1", "health", "high", "Station ST03 stopped sending", "raised", 11),
            alarm("al-2", "events", "critical", "Many shallow earthquakes in ten minutes", "acknowledged", 45),
          ]
        : [],
    },
    "/api/alarms/v1/rota": { teams: [{ team_id: "duty", display_name: "Duty", members: [{ email: "ana@kaldera.local", display_name: "Ana" }, { email: "budi@kaldera.local", display_name: "Budi" }], on_duty: { primary: "ana@kaldera.local", secondary: "budi@kaldera.local", until: at(-180) } }] },
    "/api/aviation/v1/volcanoes": { volcanoes: [{ volcano: "volcano1", colour_code: on ? "red" : "green", last_notice: on ? { id: "n-1", sent_at: at(35) } : null, open: null, due: { state: on ? "overdue" : "none", due_at: on ? at(5) : null } }] },
    "/api/aviation/v1/notices": { notices: on ? [{ id: "n-1", number: "2026/14", sent_at: at(35), sent_by: "ana@kaldera.local", current_code: "red", broadcast_id: "bc-1" }] : [] },
    "/api/aviation/v1/observations": { observations: on ? [{ id: "ob-1", observed_at: at(32), height_m: 3200, height_ref: "abv_source", direction: "SW", created_by: "budi@kaldera.local" }] : [] },
    "/api/broadcast/v1/broadcasts": {
      broadcasts: on ? [{ id: "bc-1", title: "Aviation notice 2026/14", sent_at: at(35), sent_by: "ana@kaldera.local", recipient_count: 4 }, { id: "bc-2", title: "Level 4 for the river villages", sent_at: at(26), sent_by: "ana@kaldera.local", recipient_count: 118 }] : [],
    },
    "/api/obslog/v1/entries": {
      entries: on ? [{ id: "en-1", observed_at: at(38), plume: { observed: true, height_m: 1500, drift: "SW" }, activity: [{ kind: "pyroclastic_flow", direction: "SW" }], sounds: ["booming"], notes: "", created_by: "budi@kaldera.local" }] : [],
    },
  };
}
