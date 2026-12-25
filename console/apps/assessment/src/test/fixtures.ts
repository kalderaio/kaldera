/**
 * Assessments as the events service sends them, for unit tests and the console's accessibility
 * check: a daily report with evidence (counts per hour, a located event, an alert) and a level history.
 */
import { assessmentSchema, type Assessment } from "../api/schemas";

const DAY = 86_400_000;

export function snapshotJson(now = Date.now()) {
  const start = Math.floor((now - DAY) / DAY) * DAY - 7 * 3_600_000;
  const bins = Array.from({ length: 24 }, (_, i) => new Date(start + i * 3_600_000).toISOString());
  const vta = bins.map((_, i) => (i % 5 === 0 ? 2 : i % 3 === 0 ? 1 : 0));
  const vtb = bins.map((_, i) => (i % 4 === 0 ? 1 : 0));
  const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
  return {
    computed_at: new Date(now - 600_000).toISOString(),
    bin: "hour",
    seismicity: {
      volcano: "volcano1",
      timezone: "Asia/Jakarta",
      bin: "hour",
      bins,
      types: ["VTA", "VTB"],
      counts: { VTA: vta, VTB: vtb },
      energy_j: { VTA: vta.map((v) => v * 2e6), VTB: vtb.map((v) => v * 5e5) },
      total: { counts: vta.map((v, i) => v + vtb[i]!), energy_j: vta.map((v, i) => v * 2e6 + vtb[i]! * 5e5) },
      largest: { id: "00000000-0000-4000-8000-000000000001", time: bins[5], type: "VTA", magnitude: 2.1, magnitude_type: "ML" },
      awaiting_review: 3,
    },
    totals: { events: sum(vta) + sum(vtb), energy_j: sum(vta) * 2e6 + sum(vtb) * 5e5, by_type: { VTA: sum(vta), VTB: sum(vtb) } },
    previous: { start: new Date(start - DAY).toISOString(), end: new Date(start).toISOString(), events: 9, energy_j: 1.2e7, by_type: { VTA: 6, VTB: 2, ROCKFALL: 1 } },
    hypocentres: {
      located: 2,
      depth_min_km: -1.2,
      depth_median_km: 0.4,
      depth_max_km: 2.1,
      rows: [
        { id: "h1", time: bins[5], type: "VTA", latitude: -7.55, longitude: 100.44, depth_km: 2.1, magnitude: 2.1, rms_s: 0.1, semi_major_km: 0.3, depth_uncertainty_km: 0.4 },
        { id: "h2", time: bins[9], type: "VTB", latitude: -7.538, longitude: 100.448, depth_km: -1.2, magnitude: null, rms_s: 0.2, semi_major_km: 0.5, depth_uncertainty_km: 0.6 },
      ],
    },
    alerts: [
      { id: "a1", volcano: "volcano1", rule_id: "vt-swarm", name: "//events.openkaldera.org/alerts/a1", display_name: "VT swarm", severity: "warning", measure: "count", types: ["VTA", "VTB"], window_s: 3600, threshold: 15, state: "resolved", started_at: bins[6], updated_at: bins[8], resolved_at: bins[8], value: 12, peak: 18, event_ids: [], acknowledged_by: "sei", acknowledged_at: bins[7] },
    ],
  };
}

export function assessmentJson(over: Record<string, unknown> = {}, now = Date.now()) {
  const start = Math.floor((now - DAY) / DAY) * DAY - 7 * 3_600_000;
  return {
    id: "11111111-1111-4111-8111-111111111111",
    volcano: "volcano1",
    kind: "daily",
    period_start: new Date(start).toISOString(),
    period_end: new Date(start + DAY).toISOString(),
    timezone: "Asia/Jakarta",
    status: "draft",
    version: 3,
    author: "ana@obs",
    created_at: new Date(now - 3_600_000).toISOString(),
    updated_at: new Date(now - 600_000).toISOString(),
    summary_id: "Terekam 12 gempa VTA dan 6 gempa VTB.",
    summary_en: "12 VTA and 6 VTB events were recorded.",
    interpretation_id: "",
    interpretation_en: "",
    recommendations_id: "",
    recommendations_en: "",
    level: null,
    level_before: "siaga",
    reviewer: "",
    published_at: null,
    withdrawn_at: null,
    withdraw_reason: "",
    self_published: false,
    snapshot: snapshotJson(now),
    transitions: [
      { seq: 1, at: new Date(now - 3_600_000).toISOString(), actor: "ana@obs", transition: "create", comment: "" },
      { seq: 2, at: new Date(now - 1_800_000).toISOString(), actor: "ana@obs", transition: "update", comment: "" },
      { seq: 3, at: new Date(now - 600_000).toISOString(), actor: "ana@obs", transition: "update", comment: "" },
    ],
    ...over,
  };
}

export function assessmentFixture(over: Record<string, unknown> = {}): Assessment {
  return assessmentSchema.parse(assessmentJson(over));
}

export function levelsJson(now = Date.now()) {
  return {
    current: { level: "siaga", since: new Date(now - 120 * DAY).toISOString(), assessment_id: "22222222-2222-4222-8222-222222222222", by: "sei@obs" },
    history: [
      { id: 2, volcano: "volcano1", level: "siaga", previous: "waspada", at: new Date(now - 120 * DAY).toISOString(), assessment_id: "22222222-2222-4222-8222-222222222222", by: "sei@obs" },
      { id: 1, volcano: "volcano1", level: "waspada", previous: null, at: new Date(now - 300 * DAY).toISOString(), assessment_id: "33333333-3333-4333-8333-333333333333", by: "sei@obs" },
    ],
  };
}
