/**
 * Accessibility checks for every first-party app: each page renders in the real shell with recorded
 * responses (fixtures/demo.json) and is checked with axe-core against WCAG 2.x A and AA, plus one h1, the shell's
 * landmarks and skip link. Colour contrast is not checked: jsdom does not paint, so the design tokens are checked
 * separately.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import axe from "axe-core";
import { ConsoleApp } from "@openkaldera/shell";
import { MemoryAppStore } from "@openkaldera/shell";
import { clearToken, requestStepUp, SessionProvider, setToken } from "@openkaldera/sdk";
import { setLocale } from "@openkaldera/i18n";
import { FIRST_PARTY_APPS } from "../apps";
import { PROJECTS, REGION } from "../config";
import fixtures from "./fixtures/demo.json";
import inventoryFixture from "../../apps/stations/src/inventory/inventory.fixture.json";
import { assessmentJson, levelsJson } from "../../apps/assessment/src/test/fixtures";
// The picker's side panel: the picker page itself draws on canvas, so the panel is checked on its own.
import { Dock } from "../../apps/picker/src/picker/dock/Dock";
import { DOCK_PANELS } from "../../apps/picker/src/picker/dock/state";
import { DEFAULT_SETTINGS } from "../../apps/picker/src/shared/util";
// workbench
// The analysis workbench reads a channel's response and raw samples from FDSN: a synthetic minute here.
import { encodeWaveform, WaveClient } from "@openkaldera/wavecharts";
// end workbench
// The deformation service answers from its preview model, registered here as a fixture.
import "../../apps/deformation/src/mock";
// The planner's mock API, a fixture that follows its contract.
import "../../apps/planner/src/mock";
// The broadcast mock API, a fixture that follows its contract.
import "../../apps/broadcast/src/mock";
// The twin's mock API, a fixture that follows its contract.
import "../../apps/twin/src/mock";
// lahar
// Responses recorded from the lahar service with its sample data.
import { laharApi } from "../../apps/lahar/src/test/fixtures";
// end lahar
// gas
// Responses recorded from the gas service with its sample data.
import { gasApi } from "../../apps/gas/src/test/fixtures";
// end gas
// infrasound
// Responses in the infrasound service's shapes: an array with windows and detections, and a tracked dome camera.
import { infrasoundApi } from "../../apps/infrasound/src/test/fixtures";
import { domeApi } from "../../apps/cameras/src/dome/fixtures";
import { recordingsApi } from "../../apps/cameras/src/recordings/fixtures";
import { assistantApi } from "../../apps/assistant/src/test/fixtures";
// end infrasound
// thermal
// Responses recorded from the thermal service over synthetic frames, hotspots and an InSAR series.
import { THERMAL_SID, thermalApi } from "../../apps/thermal/src/test/fixtures";
// end thermal
// similarity
// Responses recorded from the similarity service over synthetic repeats.
import { IDS as SIM_IDS, similarityApi } from "../../apps/similarity/src/test/fixtures";
// end similarity
// forecast
// Responses in the shapes of the forecast service and the criteria routes, over synthetic series.
import { FIT_ID as FC_FIT, forecastApi } from "../../apps/forecast/src/test/fixtures";
// end forecast
// asl
// Responses recorded from the asl service over a synthetic source on a known track.
import { aslApi } from "../../apps/rsam/src/asl/test/fixtures";
// end asl
// aviation
// Responses recorded from the aviation service with its sample data.
import { aviationApi } from "../../apps/aviation/src/test/fixtures";
// end aviation
// eruption
import { answers as eruptionAnswers, type Scene as EruptionScene } from "../../apps/eruption/src/test/fixtures";
let eruptionScene: EruptionScene = "erupting";
import hazardZones from "../../../deploy/local/config/hazard-zones.json";
// end eruption
// obslog
// Responses recorded from the obslog service with its sample data.
import { obslogApi } from "../../apps/obslog/src/test/fixtures";
// end obslog
// correlate
import { boardsApi, measurementsApi } from "../../apps/correlate/src/test/fixtures";
/** Set while a board is open: its lanes read a volcano of their own, not the other pages' samples. */
let correlateScene = false;
// end correlate
// alarms
// Responses recorded from the alarms service with its sample data.
import { alarmsApi } from "../../apps/alarms/src/test/fixtures";
// end alarms
// twin volcano
// Responses recorded from the twin service's volcano part.
import { twinVolcanoApi } from "../../apps/twin/src/volcano/test/fixtures";
// end twin volcano

const FIX = fixtures as Record<string, unknown>;

/**
 * The recorded gateway reports, made current and put in a fault state (test the visual when it shows
 * a problem): gw-dev-b cannot reach Scream! and has a backlog, and is missing one stream that gw-dev-a has.
 */
function faultyGateways(): unknown {
  const raw = structuredClone(FIX["/api/device/v1/gateways"]) as { gateways: { id: string; received_at: string; status: Record<string, unknown> & { conditions: { type: string; status: boolean; reason?: string; cause?: string; layer?: string; message?: string; since: string }[]; streams: { last_arrival: string; last_end: string }[] } }[] };
  const now = Date.now();
  for (const g of raw.gateways) {
    g.received_at = new Date(now - 2000).toISOString();
    for (const s of g.status.streams) {
      s.last_arrival = new Date(now - 1500).toISOString();
      s.last_end = new Date(now - 2000).toISOString();
    }
    // Radio-link probes: one healthy link, one weak, and on gw-dev-b one down.
    g.status.links =
      g.id === "gw-dev-b"
        ? [{ link_id: "link-st04", target: "10.10.4.2", up: false, since: new Date(now - 400_000).toISOString(), rtt_ms: null, loss: 1, signal: { rssi_dbm: -92, snr_db: 3 } }]
        : [
            { link_id: "link-alpha", target: "10.10.1.1", up: true, since: new Date(now - 86_400_000).toISOString(), rtt_ms: 18.4, loss: 0.01, signal: { rssi_dbm: -61, snr_db: 28 } },
            { link_id: "link-st01", target: "10.10.1.2", up: true, since: new Date(now - 3_600_000).toISOString(), rtt_ms: 74.2, loss: 0.12, signal: { rssi_dbm: -79, snr_db: 11.5 } },
          ];
    const at = (ms: number) => new Date(now - ms).toISOString();
    const scream = { id: "scream", kind: "scream", addr: "127.0.0.1:15670", mapped_streams: 2, connected: g.id !== "gw-dev-b", since: at(90_000), last_packet: at(1500), lag_seconds: 1.1, packets: 6235, gaps: 60, lost: 0, name: "screamsim", last_seq: 6360, pending_recovery: 1 };
    // gw-dev-b also reads a SeedLink server; one of its stations is refused.
    g.status.sources =
      g.id === "gw-dev-b"
        ? [
            { ...scream, message: "connection reset by peer" },
            { id: "office-sl", kind: "seedlink", addr: "127.0.0.1:18000", mapped_streams: 1, connected: true, since: at(3_600_000), last_packet: at(1200), lag_seconds: 2.4, packets: 4120, gaps: 1, lost: 3, server: "SeedLink v3.1 (2020.075) :: SLPROTO:3.1", stations: [{ station: "XX_SL01", seq: 4660, last_packet: at(1200) }, { station: "XX_SL02", refused: true }] },
          ]
        : [scream];
    if (g.id === "gw-dev-b") {
      (g.status.unmapped as unknown[]).push({ source: "office-sl", network: "XX", station: "SL01", location: "00", channel: "HHN", kind: "data", sample_rate: 100, blocks: 120, first: at(600_000), last: at(1200) });
      g.status.conditions.push({ type: "SeedLinkConnected", status: true, since: at(3_600_000) });
      g.status.buffer_pending_bytes = 4_200_000;
      g.status.streams = g.status.streams.slice(1);
      g.status.conditions = g.status.conditions.map((c) =>
        c.type === "ScreamConnected" ? { ...c, status: false, reason: "ConnectionLost", cause: "acquisitionServers/127.0.0.1:15670", layer: "acquisition", message: "connection reset by peer", since: new Date(now - 90_000).toISOString() } : c,
      );
    }
  }
  return raw;
}

/**
 * The recorded health report made current, with Alpha's stations (ST01, ST04) not arriving behind an open
 * connectivity incident, and one acquisition incident resolved earlier today.
 */
function faultyHealth(): unknown {
  const h = structuredClone(FIX["/api/health/v1/health"]) as { at: string; healthy: boolean; open: unknown[]; incidents: unknown[]; incidents_by_layer: Record<string, number>; streams: { sid: string; gateway_last_end?: string | null; ingest_last_end?: string | null; archive_last_end?: string | null; stops_at?: string | null; root_cause?: string | null }[] };
  const now = Date.now();
  const at = (s: number) => new Date(now - s * 1000).toISOString();
  h.at = at(1);
  h.healthy = false;
  for (const s of h.streams) {
    const down = /_ST0[14]_/.test(s.sid);
    s.gateway_last_end = down ? at(600) : at(2);
    s.ingest_last_end = down ? at(600) : at(2);
    s.archive_last_end = down ? at(600) : at(3);
    s.stops_at = down ? "gateway" : null;
    s.root_cause = down ? "post/site-pos-alpha" : null;
  }
  const incident = { root: { id: "site-pos-alpha", kind: "post", layer: "connectivity" }, reason: "every station behind the post is silent", evidence: ["ST01 silent for 10 min", "ST04 silent for 10 min"], impacted: [{ id: "ST01", kind: "station", layer: "field-infrastructure" }] };
  h.incidents = [incident];
  h.incidents_by_layer = { connectivity: 1 };
  h.open = [
    { ...incident, key: "post/site-pos-alpha", owner: "network", opened_at: at(600), last_seen: at(1) },
    { root: { id: "link-st04", kind: "link", layer: "connectivity" }, reason: "radio probe loss 100%", evidence: ["no reply for 5 min"], impacted: [{ id: "ST04", kind: "station", layer: "field-infrastructure" }], key: "link/link-st04", owner: "network", opened_at: at(400), last_seen: at(1) },
  ];
  return h;
}

/** QC in a fault state: a flatline (fault), a latency warning, high amplitude (information) and an unlocked GPS. */
function faultyQc(): unknown {
  const at = (sec: number) => new Date(Date.now() - sec * 1000).toISOString();
  const flag = (kind: string, severity: string, ago: number, detail = "") => ({ kind, severity, since: at(ago), detail });
  return {
    streams: [
      { sid: "FDSN:XX_ST03_00_H_H_Z", baseline_rms: 900, latency_p95: 1.2, flags: [flag("flatline", "fault", 1200, "constant value for 20 minutes")] },
      { sid: "FDSN:XX_ST05_00_H_H_Z", baseline_rms: 800, latency_p95: 22, flags: [flag("latency", "warning", 300, "p95 22 s")] },
      { sid: "FDSN:XX_ST02_00_H_H_Z", baseline_rms: 700, latency_p95: 1, flags: [flag("noise-high", "info", 120, "RMS 6× baseline")] },
    ],
    gps: [{ station: "XX_ST04", locked: false, since: at(1500), text: "GPS unlocked" }],
    limits: { battery_fault_v: 11.5, battery_warning_v: 12, mass_position_warning_pct: 50, temperature_low_c: -5, temperature_high_c: 55 },
    // State of health: a battery fault, a low-battery warning, a mass off centre, and healthy stations.
    soh: [
      { station: "XX_ST01", at: at(10), battery_v: 11.3, temperature_c: 31.5, mass_position_pct: { Z: -4, N: 0, E: 2.1 }, flags: [flag("battery-low", "fault", 900, "11.3 V")] },
      { station: "XX_ST03", at: at(10), battery_v: 11.9, temperature_c: 27.2, mass_position_pct: { Z: 62, N: -3, E: 1 }, flags: [flag("battery-low", "warning", 300, "11.9 V"), flag("mass-position", "warning", 3600, "Z 62%")] },
      { station: "XX_ST05", at: at(10), battery_v: 12.7, temperature_c: 28, mass_position_pct: { Z: 1, N: 2, E: -3 }, flags: [] },
    ],
  };
}

function sohHistory(): string {
  const now = Date.now();
  return Array.from({ length: 120 }, (_, i) => {
    const at = new Date(now - (120 - i) * 60_000).toISOString();
    return JSON.stringify({ station: "XX_ST01", at, battery_v: 12.4 - i * 0.009, temperature_c: 27 + Math.sin(i / 10) * 3, mass_pos: { Z: -4, N: 0, E: 2.1 } });
  }).join("\n");
}

function qcMinutes(): string {
  const now = Date.now();
  return Array.from({ length: 30 }, (_, i) => JSON.stringify({ sid: "FDSN:XX_ST03_00_H_H_Z", minute: new Date(now - (30 - i) * 60_000).toISOString(), expected: 6000, samples: i % 7 === 0 ? 5400 : 6000, rms: 900 * (i > 20 ? 0.01 : 1) })).join("\n");
}

function faultyHistory(): unknown {
  const now = Date.now();
  const at = (s: number) => new Date(now - s * 1000).toISOString();
  return { incidents: [{ key: "gateway/gw-dev-b", owner: "platform-edge", opened_at: at(7200), last_seen: at(5400), resolved_at: at(5400), root: { id: "gw-dev-b", kind: "gateway", layer: "acquisition" }, reason: "Scream! unreachable", evidence: [], impacted: [] }] };
}

// Location: a layered model (uncalibrated), and events with absolute (NonLinLoc) and relocated (GrowClust) origins.
const locationSettings = {
  summit: { lat: -7.5407, lon: 100.4457, elevation_m: 2930 },
  max_depth_km: 12,
  model: { name: "andesitic-generic", calibrated: false, layers: [{ top_km: -3, vp_km_s: 2.2, vp_vs: 1.8 }, { top_km: 0, vp_km_s: 3.4, vp_vs: 1.76 }, { top_km: 2, vp_km_s: 4.6, vp_vs: 1.75 }, { top_km: 6, vp_km_s: 5.8, vp_vs: 1.73 }] },
};
const RELOCATED_EVENT = "20000000-0000-4000-8000-000000000001";
const COPIED_EVENT = "30000000-0000-4000-8000-000000000000";
// Catalogues: main, a training catalogue the admin owns (with a group member) and an archived research one.
const OWNER = { kind: "user", id: "admin@kaldera.local", role: "owner" };
const catalogueDoc = (id: string, over: Record<string, unknown> = {}) => ({
  name: `//events.openkaldera.org/catalogues/${id}`, id, display_name: id, kind: "research", volcanoes: ["volcano1"], description: "", visibility: "members", settings: { automatic: [] },
  archived_at: null, created_at: "2026-11-01T00:00:00Z", created_by: "admin@kaldera.local", members: [OWNER], ...over,
});
const CATALOGUES = [
  catalogueDoc("main", { display_name: "main", kind: "official", volcanoes: [], settings: { automatic: ["measure", "locate", "classify"] } }),
  catalogueDoc("interns-2026", { display_name: "Interns 2026", kind: "training", description: "Semester picking practice on real Volcano 1 cases.", members: [OWNER, { kind: "group", id: "g-interns", role: "analyst", expires_at: "2027-02-01T00:00:00Z" }, { kind: "user", id: "sei@obs", role: "reviewer" }] }),
  catalogueDoc("swarm-study", { display_name: "Swarm study", archived_at: "2026-11-20T00:00:00Z" }),
];
function origin(method: string, over: Record<string, unknown> = {}) {
  const at = new Date(Date.now() - 3600_000).toISOString();
  return {
    id: `o-${method}`, method, time: at, latitude: -7.545, longitude: 100.447, depth_km: 2.1, depth_type: "from location", semi_major_km: 0.4, semi_minor_km: 0.25, azimuth_deg: 30,
    depth_uncertainty_km: 0.6, time_uncertainty_s: 0.05, rms_s: 0.06, azimuthal_gap_deg: 120, used_phase_count: 9, used_station_count: 5, min_distance_km: 1.2,
    earth_model: "", evaluation_mode: "automatic", evaluation_status: "preliminary", author: "app:locator", created_at: at, arrivals: [], ...over,
  };
}
const origins = [
  origin("growclust-andesitic-generic-v1", { depth_km: 2.6, depth_uncertainty_km: 0.08, semi_major_km: 0.05, semi_minor_km: 0.04, created_at: new Date(Date.now() - 600_000).toISOString() }),
  origin("nonlinloc-andesitic-generic-v1"),
  origin("grid-l2-homogeneous-v1", { depth_km: 0.9, depth_uncertainty_km: 0.4, earth_model: "homogeneous vp=2.50 vp/vs=1.73", rms_s: 0.11 }),
];
let noRelocations = false;
function hypocenterRows(all: boolean) {
  const now = Date.now();
  const rows = [];
  for (let i = 0; i < 12; i++) {
    const base = { id: i === 0 ? RELOCATED_EVENT : `2000000${i}-0000-4000-8000-000000000000`, time: new Date(now - (i + 1) * 3 * 3600_000).toISOString(), type: i % 2 ? "VTB" : "VTA", magnitude: 0.8 + (i % 4) * 0.4, rms_s: 0.06, semi_major_km: 0.4, depth_uncertainty_km: 0.5, evaluation_mode: "automatic" };
    const abs = { ...base, latitude: -7.545 + Math.sin(i) * 0.01, longitude: 100.447 + Math.cos(i) * 0.01, depth_km: 1 + (i % 5) * 0.7, method: "nonlinloc-andesitic-generic-v1", earth_model: "", created_at: base.time };
    const rel = { ...abs, latitude: -7.544 + Math.sin(i) * 0.004, longitude: 100.446 + Math.cos(i) * 0.004, depth_km: 2 + (i % 5) * 0.3, method: "growclust-andesitic-generic-v1", created_at: new Date(now - 600_000).toISOString() };
    const relocated = i < 8 && !noRelocations;
    if (!all) rows.push(relocated ? rel : abs);
    else rows.push(abs, ...(relocated ? [rel] : []));
  }
  return rows;
}

const volcanoSettingsDoc = {
  display_name: "Volcano 1", timezone: "Asia/Jakarta", stations: ["XX.ST01", "XX.ST03", "XX.ST04"],
  magnitude: { streams: ["FDSN:XX_ST01_00_H_H_Z"], types: ["VTA", "VTB"] },
  location: { summit: { lat: -7.5407, lon: 100.4457, elevation_m: 2930 }, vp_km_s: 2.5, vp_vs: 1.73, radius_km: 10, max_depth_km: 15,
    model: { name: "generic-andesitic", version: 1, layers: [{ top_km: -3, vp_km_s: 2.5, vp_vs: 1.73 }, { top_km: 0, vp_km_s: 4, vp_vs: 1.73 }, { top_km: 4, vp_km_s: 5.6, vp_vs: 1.73 }, { top_km: 14, vp_km_s: 6.5, vp_vs: 1.73 }] } },
  alerts: { rules: [{ id: "vt-swarm", display_name: "VT swarm", types: ["VTA", "VTB"], measure: "count", window_s: 3600, threshold: 5, severity: "warning" }] },
  classification: { mode: "rules", lag_s: 60 },
  detector: { enabled: true, channel: "HHZ", min_stations: 3, band_hz: [1, 15], sta_s: 1, lta_s: 30, trigger_on: 3.5, trigger_off: 1.5 },
  mlpicker: { enabled: true, channels: "HH?", min_stations: 3 },
  rsam: { enabled: true, input_channel: "HHZ", lag_s: 90 },
  spectral: { enabled: true, input_channel: "HHZ", lag_s: 90, ssam: { low_hz: 0.25, high_hz: 25, bands: 16 }, fi: { lower: [1, 2], upper: [10, 20] }, dsar: { numerator: [4.5, 8], denominator: [8, 16] } },
  asl: { enabled: true, stations: ["XX.ST01", "XX.ST03", "XX.ST04"], band_hz: [5, 10], wave: "surface", q: 50, speed_km_s: 1.5, min_stations: 3, grid: { half_width_km: 6, spacing_m: 120 }, site_factors: { "XX.ST01": 1.4 }, dr: { enabled: true, alarm_cm2: 2, alarm_minutes: 10 } },
};

const stationXml = `<?xml version="1.0"?><FDSNStationXML xmlns="http://www.fdsn.org/xml/station/1"><Network code="XX">${[
  ["ST01", -7.5462, 100.4368], ["ST03", -7.559, 100.471], ["ST04", -7.5105, 100.429], ["ST05", -7.585, 100.455],
].map(([c, la, lo]) => `<Station code="${c}"><Latitude>${la}</Latitude><Longitude>${lo}</Longitude><Elevation>2000</Elevation><Site><Name>${c}</Name></Site></Station>`).join("")}</Network></FDSNStationXML>`;

const healthSettings = {
  scopes: [
    { scope: "platform", version: 2, updated_by: "operator@kaldera.local", updated_at: new Date(Date.now() - 3_600_000).toISOString(), note: "",
      doc: { stale_after: "60s", owners: { streams: { team: "Data operations" } }, kafka_lag: { after: "15m", groups: { "projector-segments": "1h" } }, apps: [{ name: "rsam", input_channel: "HHZ", output_location: "RS", output_channel: "UXZ", freshness: "3m" }] } },
  ],
};

const deformationSettings = {
  scopes: [{ scope: "volcano1", version: 2, updated_by: "reviewer@kaldera.local", updated_at: new Date(Date.now() - 86_400_000).toISOString(), note: "", doc: {
    reference: "REF1",
    stations: [
      { code: "ST01", site_id: "site-st01", role: "monitoring", receiver: "Demo geodetic receiver G5", antenna: "Demo choke ring CR-2" },
      { code: "ST03", site_id: "site-st03", role: "monitoring", receiver: "Demo geodetic receiver G5", antenna: "Demo choke ring CR-3" },
      { code: "REF1", role: "reference", lon: 100.3, lat: -7.7, height_m: 160, receiver: "Demo geodetic receiver G5", antenna: "Demo choke ring CR-3" },
    ],
    edm: [{ id: "cha-rf1", title: "Charlie – RF1", interval_days: 14, benchmark: { name: "Charlie", site_id: "site-pos-charlie" }, reflector: { name: "RF1", lon: 100.4415, lat: -7.559 } }],
  } }],
};

const qcSettings = { scopes: [{ scope: "default", version: 1, updated_by: "seed", updated_at: new Date(Date.now() - 86_400_000).toISOString(), note: "", doc: { grace: "2m", dead_factor: 0.1, soh: { battery_warn_v: 12, battery_fault_v: 11.5 } } }] };

// The event catalogue: one volcano, a few types and events, seismicity, and a firing alert.
function eventsApi(path: string, url: string): Response | null {
  if (!path.startsWith("/api/events/v1/")) return null;
  const now = Date.now();
  const at = (s: number) => new Date(now - s * 1000).toISOString();
  const suggestion = (type: string, confidence: number) => ({
    suggested_type: type, confidence, probabilities: { [type]: confidence, VTB: 0.1 }, signal_class: "vt", method: "rules", model: "", based_on_version: 1, at: at(480),
    features: { frequency_index: -0.3, peak_frequency_hz: 6.2, centroid_frequency_hz: 7.1, duration_s: 18, kurtosis: 9.4, rise_time_s: 0.4, decay: 0.8, s_phase: 1, stations: 4 },
  });
  const p = path.slice("/api/events/v1".length);
  if (p === "/settings") return json({ scopes: [{ scope: "volcano1", version: 4, updated_by: "reviewer@kaldera.local", updated_at: at(86_400), note: "", doc: volcanoSettingsDoc }] });
  if (p === "/alert-routing/settings")
    return json({ scopes: [{ scope: "routing", version: 2, updated_by: "admin@kaldera.local", updated_at: at(86_400), note: "", doc: {
      language: "id", console_url: "https://console.example.org",
      channels: { duty: { kind: "telegram", chat_id: "-1001", secret: "duty-bot-token" }, seismo: { kind: "email", to: ["seismo@example.org"], smtp: "mail.example.org:587", from: "alerts@example.org" } },
      routes: [{ name: "duty", severities: ["warning", "critical"], transitions: ["firing", "resolved"], channels: ["duty"] }, { name: "escalate", escalate_after_s: 900, channels: ["seismo"] }],
    } }] });
  if (p === "/volcanoes") return json({ volcanoes: [{ id: "volcano1", display_name: "Volcano 1", timezone: "Asia/Jakarta", magnitude: { streams: ["FDSN:XX_ST01_00_H_H_Z"] }, location: locationSettings }] });
  if (p === "/hypocenters") return json({ rows: hypocenterRows(new URLSearchParams(url.split("?")[1] ?? "").get("origins") === "all") });
  if (p === "/event-types")
    return json({ types: [
      { code: "VTA", name_en: "Deep volcano-tectonic", name_id: "Vulkanik dalam", color: "#d6336c", observation: "", sort: 10, active: true },
      { code: "VTB", name_en: "Shallow volcano-tectonic", name_id: "Vulkanik dangkal", color: "#f76707", observation: "", sort: 20, active: true },
      { code: "AWANPANAS", name_en: "Pyroclastic density current", name_id: "Awan panas guguran", color: "#c92a2a", observation: "", sort: 60, active: true },
    ] });
  const event = (i: number) => ({
    name: `//events.openkaldera.org/catalogues/main/events/00000000-0000-4000-8000-00000000000${i}`, id: `00000000-0000-4000-8000-00000000000${i}`, volcano: "volcano1", time: at(600 * (i + 1)), duration_s: 18, type: i % 2 ? "VTB" : "VTA", certainty: "known",
    evaluation_mode: i === 0 ? "automatic" : "manual", evaluation_status: "confirmed", first_station: "FDSN:XX_ST01_00_H_H_Z", note: "", method: i === 0 ? "stalta-v1+phasenet-instance-v1" : "",
    author: "ana", created_at: at(500), updated_at: at(500), version: 1, magnitude: 1.4, magnitude_type: "ML", magnitude_method: "ML-amax-v1", energy_j: 2.5e6, energy_method: "GR-1956", measured_at: at(490),
    picks: [{ sid: "FDSN:XX_ST01_00_H_H_Z", phase: "P", time: at(600 * (i + 1)), uncertainty_s: 0.08, probability: 0.91, polarity: "", onset: "", mode: "automatic", author: "app:mlpicker" }],
    amplitudes: [],
    magnitudes: [{ type: "ML", value: 1.4, method: "ML-amax-v1", station_count: 3, uncertainty: 0.1 }, { type: "Md", value: 1.7, method: "Md-default", station_count: 4, uncertainty: 0.2 }],
    classification: suggestion(i % 3 === 1 ? "VTA" : i % 2 ? "VTB" : "VTA", 0.6 + (i % 4) / 10),
  });
  // Suggested against analysts' types for the classifier page: mostly agreeing, a few confused.
  const reviewed = (i: number) => {
    const type = ["VTA", "VTB", "AWANPANAS"][i % 3]!;
    const suggested = i % 5 === 0 ? (type === "VTA" ? "VTB" : "VTA") : type;
    return { ...event(i), id: `10000000-0000-4000-8000-${String(i).padStart(12, "0")}`, type, evaluation_status: i % 4 ? "reviewed" : "final", classification: suggestion(suggested, 0.55 + (i % 5) / 10) };
  };
  if (/^\/events\/[^/]+\/files$/.test(p)) {
    const file = { captured_at: at(590), camera: "", metadata_stripped: true, uploaded: at(300), uploader: "ana", removable: true, sha256: "e".repeat(64) };
    return json({ can_add: true, files: [
      { ...file, id: "f-1", kind: "photo", filename: "rim-from-the-post.jpg", content_type: "image/jpeg", size: 2_400_000 },
      { ...file, id: "f-2", kind: "photo", filename: "ST01-crater.jpg", content_type: "image/jpeg", size: 310_000, camera: "FDSN:XX_ST01_CM_Y_I_V" },
      { ...file, id: "f-3", kind: "document", filename: "field-report.pdf", content_type: "application/pdf", size: 180_000, captured_at: null, metadata_stripped: false },
    ] });
  }
  if (p === "/event-types/usage") return json({ counts: { VTA: 12, VTB: 4 } });
  if (p === "/event-types/changes") return json({ changes: [{ seq: 1, at: at(3600), actor: "admin@kaldera.local", action: "update", code: "VTA", document: {} }] });
  if (p === "/catalogues") return json({ catalogues: new URLSearchParams(url.split("?")[1] ?? "").get("archived") === "true" ? CATALOGUES : CATALOGUES.filter((c) => !c.archived_at) });
  // external catalogue exchange: an external catalogue (REGIONAL), its import plan and matchings by location.
  const extPoint = (id: string, s: number, dLat: number, dLon: number) => ({ id, time: at(s), type: "VTA", latitude: -7.5407 + dLat, longitude: 100.4457 + dLon, depth_km: 4, magnitude: 2.1, magnitude_type: "ML" });
  if (p === "/catalogues/regional")
    return json(catalogueDoc("regional", { display_name: "REGIONAL", kind: "external", description: "Catalogue of a neighbouring agency.", settings: { automatic: [], source: { agency: "REGIONAL", fdsnws: "https://fdsn.example.org", description: "" }, match: { time_s: 10, distance_km: 30, magnitude: 1 } } }));
  if (p === "/catalogues/regional/import")
    return json({
      catalogue: "regional", compare_with: "main", volcano: "volcano1", type: "VTA", uri: "events.xml", match: { time_s: 10, distance_km: 30, magnitude: 1 }, start: at(7200), end: at(600),
      counts: { incoming: 3, new: 1, updated: 1, unchanged: 0, skipped: 1, matched: 1, local_only: 1 },
      events: [
        { ...extPoint("", 7200, 0.02, -0.03), public_id: "smi:regional/1", agency: "REGIONAL", action: "new", match: { left: "", right: "00000000-0000-4000-8000-000000000000", dt_s: 1.4, distance_km: 2.3, dmag: 0.2 } },
        { ...extPoint("e2", 600, -0.1, 0.12), public_id: "smi:regional/2", agency: "REGIONAL", action: "update", existing: "e2", match: null },
        { id: "", time: "0001-01-01T00:00:00Z", type: "", latitude: null, longitude: null, depth_km: null, magnitude: null, magnitude_type: "", public_id: "", agency: "", action: "skip", reason: "event smi:regional/3 has no origin", match: null },
      ],
      local: [extPoint("00000000-0000-4000-8000-000000000000", 7201, 0.01, -0.02), extPoint("00000000-0000-4000-8000-000000000001", 3600, 0, 0.01)],
      applied: false,
    });
  if (/^\/catalogues\/[^/]+\/match$/.test(p))
    return json({
      catalogue: p.split("/")[2], with: "main", volcano: "volcano1", start: at(30 * 86_400), end: at(0), match: { time_s: 10, distance_km: 30, magnitude: 1 },
      counts: { left: 3, right: 3, both: 2, only_left: 1, only_right: 1 },
      left: [extPoint("b1", 7200, 0.02, -0.03), extPoint("b2", 3600, -0.05, 0.04), extPoint("b3", 1800, 0.2, 0.1)],
      right: [extPoint("00000000-0000-4000-8000-000000000000", 7201, 0.01, -0.02), extPoint("00000000-0000-4000-8000-000000000001", 3602, -0.04, 0.05), { ...extPoint("00000000-0000-4000-8000-000000000002", 900, 0, 0), latitude: null, longitude: null }],
      pairs: [{ left: "b1", right: "00000000-0000-4000-8000-000000000000", dt_s: -1, distance_km: 1.6, dmag: 0.1 }, { left: "b2", right: "00000000-0000-4000-8000-000000000001", dt_s: -2, distance_km: 1.5, dmag: 0 }],
      summary: { median_dt_s: -1.5, median_distance_km: 1.55, median_dmag: 0.05 },
    });
  // end external catalogue exchange
  const cat = /^\/catalogues\/([^/]+)(\/compare)?$/.exec(p);
  if (cat) {
    const doc = CATALOGUES.find((c) => c.id === cat[1]);
    if (!doc) return new Response(JSON.stringify({ error: "catalogue not found" }), { status: 404, headers: { "Content-Type": "application/json" } });
    if (!cat[2]) return json(doc);
    return json({
      catalogue: doc.id, with: "main", volcanoes: ["volcano1"], start: at(30 * 86_400), end: at(0), tolerance_s: 2,
      counts: { left: 3, right: 4, both: 2, only_left: 1, only_right: 2 },
      types: { labels: ["VTA", "VTB", "AWANPANAS"], matrix: [[1, 0, 0], [1, 0, 0], [0, 0, 0]], rows: `${doc.id} type`, columns: "main type" },
      picks: { P: { count: 2, median_s: 0.04, median_abs_s: 0.05, p90_abs_s: 0.09 } },
      matches: [0, 1].map((i) => ({ left: `c${event(i).id.slice(1)}`, right: event(i).id, dt_s: 0.1, left_type: "VTA", right_type: i % 2 ? "VTB" : "VTA" })),
      only_left: [`c${event(2).id.slice(1)}`], only_right: [event(2).id, "00000000-0000-4000-8000-000000000009"],
    });
  }
  if (p === "/events") {
    const status = new URLSearchParams(url.split("?")[1] ?? "").get("status") ?? "";
    const inCatalogue = new URLSearchParams(url.split("?")[1] ?? "").get("catalogue");
    if (inCatalogue && inCatalogue !== "main")
      return json({ events: [0, 1, 2].map((i) => ({ ...event(i), id: `c${event(i).id.slice(1)}`, type: "VTA", catalogue: inCatalogue, picks: [{ ...event(i).picks[0]!, time: new Date(Date.parse(event(i).picks[0]!.time) + 60 * (i + 1)).toISOString() }], derived_from: { catalogue: "main", event: event(i).id, version: 1 } })), next: "" });
    if (status.includes("reviewed")) return json({ events: Array.from({ length: 30 }, (_, i) => reviewed(i)), next: "" });
    return json({ events: [0, 1, 2].map(event), next: "" });
  }
  if (p === "/seismicity/statistics") {
    const bins = Array.from({ length: 25 }, (_, i) => Math.round((0.4 + i * 0.1) * 10) / 10);
    const counts = bins.map((m) => Math.max(0, Math.round(10 ** (4.1 - 1.02 * m) * (m < 1.3 ? (m - 0.3) : 1) / 4)));
    const cumulative = counts.map((_, i) => counts.slice(i).reduce((a, b) => a + b, 0));
    const times = Array.from({ length: 10 }, (_, i) => at((10 - i) * 86_400));
    const rise = (k: number) => times.map((_, i) => k * (i + 1) ** 1.5);
    return json({
      volcano: "volcano1", magnitude_type: "ML", count: cumulative[0], fmd: { bins, counts, cumulative }, mc: 1.3, b: 1.02, b_uncertainty: 0.08, a: 4.1, n_above_mc: 412, reason: "",
      b_series: Array.from({ length: 12 }, (_, i) => ({ end: at((12 - i) * 70_000), b: 0.95 + 0.02 * i, b_uncertainty: 0.09, mc: 1.2 + (i % 3) / 10, n: 100 })),
      energy: { times, cumulative_j: { VTA: rise(2e6), VTB: rise(4e5) }, cumulative_benioff: { VTA: rise(1400), VTB: rise(630) } },
    });
  }
  // Of a volcano without magnitude streams and with picks on no known stream, so no seismogram (canvas) is drawn.
  if (p === `/events/${RELOCATED_EVENT}`)
    return json({ ...event(1), id: RELOCATED_EVENT, volcano: "elsewhere", first_station: "", picks: [{ ...event(1).picks[0]!, sid: "FDSN:ZZ_NONE_00_H_H_Z" }], origin: origins[0], origins });
  if (p === `/events/${COPIED_EVENT}`)
    return json({ ...event(0), id: COPIED_EVENT, volcano: "elsewhere", first_station: "", picks: [{ ...event(0).picks[0]!, sid: "FDSN:ZZ_NONE_00_H_H_Z" }], catalogue: "interns-2026", derived_from: { catalogue: "main", event: event(0).id, version: 1 } });
  if (/^\/events\/[^/]+$/.test(p)) return json(event(0));
  if (/^\/events\/[^/]+\/revisions$/.test(p)) return json({ revisions: [] });
  if (p === "/seismicity") {
    const q = new URLSearchParams(url.split("?")[1] ?? "");
    const bins = Array.from({ length: 7 }, (_, i) => new Date(Date.parse(q.get("end") ?? at(0)) - (7 - i) * 86_400_000).toISOString());
    return json({ volcano: "volcano1", timezone: "Asia/Jakarta", bin: "day", bins, types: ["VTA", "VTB"], counts: { VTA: [1, 0, 2, 3, 1, 0, 4], VTB: [0, 1, 0, 0, 2, 1, 1] }, energy_j: { VTA: bins.map(() => 1e6), VTB: bins.map(() => 5e5) }, total: { counts: [1, 1, 2, 3, 3, 1, 5], energy_j: bins.map(() => 1.5e6) } });
  }
  const rule = (id: string, name: string, measure: string, threshold: number, value: number, severity: string) => ({ id, display_name: name, types: ["VTA", "VTB"], measure, window_s: 3600, threshold, severity, value, ratio: value / threshold, state: value >= threshold ? "firing" : "ok" });
  if (p === "/alert-rules") return json({ rules: [rule("vt-swarm", "VT swarm", "count", 15, 18, "warning"), rule("energy-day", "Daily seismic energy", "energy_j", 5e9, 1.2e9, "warning"), rule("pdc", "Pyroclastic density current", "count", 1, 0, "critical")] });
  if (p === "/alerts") {
    const state = new URLSearchParams(url.split("?")[1] ?? "").get("state");
    const alert = (id: string, st: string) => ({ id, volcano: "volcano1", rule_id: "vt-swarm", name: `//events.openkaldera.org/alerts/${id}`, display_name: "VT swarm", severity: "warning", measure: "count", types: ["VTA", "VTB"], window_s: 3600, threshold: 15, state: st, started_at: at(1800), updated_at: at(60), resolved_at: st === "resolved" ? at(30) : null, value: 18, peak: 21, event_ids: ["00000000-0000-4000-8000-000000000000"], acknowledged_by: st === "resolved" ? "sei" : "", acknowledged_at: st === "resolved" ? at(900) : null });
    return json({ alerts: state === "resolved" ? [alert("a2", "resolved")] : [alert("a1", "firing")] });
  }
  // Activity assessment: a draft daily report with its evidence, one in review, one published, and the level.
  if (p === "/assessments") {
    const q = new URLSearchParams(url.split("?")[1] ?? "");
    const all = [assessmentJson(), assessmentJson({ id: "44444444-4444-4444-8444-444444444444", status: "in_review", author: "budi@obs" }), assessmentJson({ id: "55555555-5555-4555-8555-555555555555", status: "published", level: "siaga", reviewer: "sei@obs", published_at: at(86_400) })];
    const shown = all.filter((a) => !q.get("status") || a.status === q.get("status"));
    return json({ assessments: shown.map(({ snapshot: _s, transitions: _t, ...a }) => a), total: shown.length });
  }
  if (/^\/assessments\/[^/]+$/.test(p)) return json(assessmentJson(p.endsWith("4444") ? { status: "in_review", author: "budi@obs" } : {}));
  if (p === "/activity-levels") return json(levelsJson());
  if (p === "/events/stream") {
    const stream = new ReadableStream<Uint8Array>({ start: (c) => c.enqueue(new TextEncoder().encode(": connected\n\n")) });
    return new Response(stream, { status: 200, headers: { "Content-Type": "text/event-stream" } });
  }
  return null;
}

/** Agent updates: two releases and a halted rollout (wave 1 has a rolled-back station), with a completed agent and program rollout before it; three programs, one restarting on ST04. */
/** Set: the signed-in person is an intern who may open only these apps (the console hides the others). */
let meApps: string[] | null = null;
let fleetIdle = false;
function fleetApi(path: string): Response | null {
  if (!path.startsWith("/api/fleet/v1/")) return null;
  const at = (sec: number) => new Date(Date.now() - sec * 1000).toISOString();
  const build = (version: string, platform: string, ago: number) => ({ name: `//fleet.openkaldera.org/flavors/standard/releases/${version}/platforms/${platform}`, flavor: "standard", version, platform, sha256: "9f".repeat(32), size: 8_123_456, signature: "c2ln", url: `/v1/releases/standard/${version}/${platform}`, uploaded_at: at(ago), uploaded_by: "admin@kaldera.local" });
  const station = (id: string, ring: number, over: Record<string, unknown>) => ({ station_id: id, ring, platform: "linux-arm64", from_version: "0.1.0", version: "0.1.0", update_state: "", online: true, healthy: true, passed: false, detail: "", ...over });
  const halted = {
    name: "//fleet.openkaldera.org/rollouts/ro-2", id: "ro-2", version: "0.2.0", state: "halted", halt_reason: "ST03 rolled back: health check failed after restart", soak_minutes: 30, timeout_minutes: 60,
    rings: [
      { name: "canary", stations: ["ST01"], state: "passed", started_at: at(7200), passed_at: at(5000) },
      { name: "wave 1", stations: ["ST02", "ST03"], state: "failed", started_at: at(5000), passed_at: null },
      { name: "wave 2", stations: ["ST04", "ST05"], state: "pending", started_at: null, passed_at: null },
    ],
    stations: [
      station("ST01", 0, { version: "0.2.0", update_state: "confirmed", passed: true }),
      station("ST02", 1, { version: "0.2.0", update_state: "confirmed" }),
      station("ST03", 1, { platform: "linux-armv7", update_state: "rolled_back", detail: "health check failed after restart" }),
    ],
    created_at: at(7200), created_by: "admin@kaldera.local", updated_at: at(60),
  };
  const done = { ...halted, name: "//fleet.openkaldera.org/rollouts/ro-1", id: "ro-1", version: "0.1.0", state: "completed", halt_reason: "", rings: [{ name: "wave 1", stations: ["ST01", "ST03"], state: "passed", started_at: at(864_000), passed_at: at(860_000) }], stations: [station("ST01", 0, { passed: true }), station("ST03", 0, { passed: true })], created_at: at(864_000) };
  const sensor = { ...done, name: "//fleet.openkaldera.org/rollouts/ro-0", id: "ro-0", program: "so2-sensor", version: "1.2.0", created_at: at(1_200_000) };
  const bundle = (program: string, version: string, platform: string, command: string[], ago: number) => ({ name: `//fleet.openkaldera.org/programs/${program}/releases/${version}/platforms/${platform}`, program, version, platform, sha256: "7a".repeat(32), size: 412_345, signature: "c2ln", url: `/v1/programs/${program}/releases/${version}/${platform}`, command, uploaded_at: at(ago), uploaded_by: "admin@kaldera.local" });
  if (path === "/api/fleet/v1/programs")
    return json({ programs: [
      { name: "//fleet.openkaldera.org/programs/so2-sensor", id: "so2-sensor", releases: [bundle("so2-sensor", "1.3.0", "any", ["python3", "-m", "so2_sensor"], 3600), bundle("so2-sensor", "1.2.0", "any", ["python3", "-m", "so2_sensor"], 1_300_000)], stations: ["ST01", "ST04"] },
      { name: "//fleet.openkaldera.org/programs/tilt-reader", id: "tilt-reader", releases: [bundle("tilt-reader", "0.4.1", "linux-arm64", ["./tilt-reader", "--serial", "/dev/ttyUSB0"], 86_400)], stations: ["ST01"] },
      { name: "//fleet.openkaldera.org/programs/camera-sync", id: "camera-sync", releases: [bundle("camera-sync", "0.1.0", "linux-armv7", ["./camera-sync"], 86_400)], stations: [] },
    ] });
  if (path === "/api/fleet/v1/releases") return json({ releases: [build("0.2.0", "linux-arm64", 9000), build("0.2.0", "linux-armv7", 9000), build("0.1.0", "linux-arm64", 900_000)] });
  if (path === "/api/fleet/v1/rollouts") return json({ rollouts: fleetIdle ? [done, sensor] : [halted, done, sensor] });
  if (path === "/api/fleet/v1/rollouts/ro-2") return json(halted);
  if (path === "/api/fleet/v1/rollouts/ro-1") return json(done);
  if (path === "/api/fleet/v1/rollouts/ro-0") return json(sensor);
  return null;
}

/**
 * Logs for the last hour: errors in the Fleet service around one failed request, warnings from Ingest, and a
 * plain-text line without a level. `q` filters the lines and the volume, so a search for an absent word is empty.
 */
let logsDown = false;
function logsApi(path: string, url: string): Response | null {
  if (!path.startsWith("/api/logs/")) return null;
  if (logsDown) return new Response("loki: dial tcp 10.0.0.12:3100: connect: connection refused", { status: 502, headers: { "Content-Type": "text/plain" } });
  const q = new URLSearchParams(url.split("?")[1] ?? "");
  const at = (sec: number) => new Date(Date.now() - sec * 1000).toISOString().replace("Z", "123456Z");
  const lines = [
    { time: at(30), service: "fleet", level: "error", message: "rollout halted", request_id: "req-7f3a", fields: { rollout: "ro-2", station: "ST03", reason: "health check failed after restart" } },
    { time: at(31), service: "fleet", level: "warn", message: "station rolled back", request_id: "req-7f3a", fields: { station: "ST03", from: "0.2.0", to: "0.1.0" } },
    { time: at(95), service: "ingest", level: "warn", message: "late packets dropped", fields: { stream: "XX.ST02.00.HHZ", count: "14" } },
    { time: at(240), service: "registry", level: "info", message: "network document saved", request_id: "req-51c0", fields: { version: "42", actor: "admin@kaldera.local" } },
    { time: at(600), service: "agent-st01", level: "unknown", message: "modem: signal -97 dBm", fields: {}, raw: "modem: signal -97 dBm" },
    { time: at(1200), service: "iam", level: "debug", message: "token issued", fields: { subject: "station:ST03" } },
    { time: at(45), service: "program:tilt-reader", station: "ST01", level: "warn", message: "no reply from the inclinometer on port 502; retrying", fields: {}, raw: "no reply from the inclinometer on port 502; retrying" },
    { time: at(50), service: "agent", station: "ST01", level: "warn", message: "upload failed; will retry", fields: { err: "status 503: event stream unavailable", retry_in: "4.5s" } },
    { time: at(55), service: "agent", station: "ST01", level: "info", message: "full logs requested", fields: { level: "info", until: "15:34:37" } },
  ];
  const text = (q.get("q") ?? "").toLowerCase();
  const levels = q.getAll("level");
  const services = q.getAll("service");
  const stations = q.getAll("station");
  const notServices = q.getAll("not_service");
  const notStations = q.getAll("not_station");
  const match = (l: { service: string; station?: string; level: string; message: string; request_id?: string }) =>
    (stations.length === 0 || stations.includes(l.station ?? "")) &&
    !notServices.includes(l.service) &&
    !notStations.includes(l.station ?? "") &&
    (!text || l.message.toLowerCase().includes(text)) && (levels.length === 0 || levels.includes(l.level)) && (services.length === 0 || services.includes(l.service)) && (!q.get("request_id") || l.request_id === q.get("request_id"));
  if (path === "/api/logs/v1/logs/services") return json({ services: stations.length ? ["agent", "program:tilt-reader"] : ["agent", "agent-st01", "fleet", "iam", "ingest", "program:tilt-reader", "registry"] });
  if (path === "/api/logs/v1/logs/stations") return json({ stations: ["ST01", "ST03"] });
  if (path === "/api/logs/v1/logs/lines") {
    const end = q.get("end");
    const found = lines.filter(match).filter((l) => !end || l.time <= end).sort((a, b) => (q.get("direction") === "forward" ? a.time.localeCompare(b.time) : b.time.localeCompare(a.time)));
    return json({ lines: found, truncated: !text && !end && found.length > 3 });
  }
  if (path === "/api/logs/v1/logs/volume") {
    const end = Date.now();
    const step = 60;
    const times = Array.from({ length: 60 }, (_, i) => new Date(end - (60 - i) * step * 1000).toISOString());
    const wave = (k: number, scale: number) => times.map((_, i) => (text ? 0 : Math.round(scale * (1 + Math.sin(i / 5 + k)))));
    const by = q.get("by") === "service" ? "service" : q.get("by") === "station" ? "station" : "level";
    const levelSeries = [
      { key: "error", counts: times.map((_, i) => (text ? 0 : i > 55 ? 3 : 0)) },
      { key: "warn", counts: wave(1, 2) },
      { key: "info", counts: wave(2, 20) },
      { key: "debug", counts: wave(3, 5) },
      { key: "unknown", counts: wave(4, 1) },
    ].filter((s) => levels.length === 0 || levels.includes(s.key));
    const serviceSeries = ["fleet", "ingest", "registry", "iam", "agent-st01"].map((key, k) => ({ key, counts: wave(k, 10 - k) }));
    return json({ start: new Date(end - 3600_000).toISOString(), end: new Date(end).toISOString(), step_seconds: step, by, times, series: by === "level" ? levelSeries : by === "station" ? [{ key: "ST01", counts: wave(0, 2) }, { key: "ST03", counts: wave(1, 1) }] : serviceSeries });
  }
  return null;
}

/**
 * The registry document with acquisitions: an agent driver and a gateway reading ST01, a legacy script on a
 * Windows PC writing to a database, and a migrating agent program behind the link that is down. The station
 * status adds the agent's components, one failing on ST04.
 */
function withAcquisitions(): unknown {
  const doc = structuredClone(FIX["/api/registry/v1/network"]) as { assets: unknown[]; instruments: unknown[]; events?: unknown[]; acquisitions?: unknown[]; gateways?: unknown[] };
  const pc = (id: string, tag: string, os: string, site: string, model: string) => ({ id, name: `//registry.openkaldera.org/assets/${id}`, asset_tag: tag, kind: "edge-computer", model, serial: "", lifecycle: "installed", site_id: site, placement: { kind: site.startsWith("site-kantor-") ? "room" : "local", x: 1, y: 1 }, os });
  doc.assets.push(pc("ast-pc-alpha", "AST-0008", "linux", "site-pos-alpha", "Demo fanless PC"), pc("ast-pc-ops", "AST-0009", "windows", "site-kantor-ops", "Demo desktop"), pc("ast-gw-01", "AST-0010", "linux", "site-kantor-server", "Demo 1U gateway"));
  doc.instruments.push({ id: "ins-bravo-wx", name: "//registry.openkaldera.org/instruments/ins-bravo-wx", site_id: "site-pos-bravo", kind: "weather", model: "Demo weather station", serial: "WX-01", placement: { kind: "local" } });
  const acq = (over: Record<string, unknown>) => ({ name: `//registry.openkaldera.org/acquisitions/${String(over.id)}`, instrument_ids: [], method: "agent-driver", protocol: "modbus-tcp", link_ids: [], output: "platform", state: "managed", ...over });
  doc.acquisitions = [
    acq({ id: "acq-st01-tilt", display_name: "ST01 tilt", instrument_ids: ["ins-st01-tilt"], host_asset_id: "ast-pc-alpha", station_code: "ST01", endpoint: "10.10.1.20:502", link_ids: ["link-st01"], software: "agent 0.1.0" }),
    acq({ id: "acq-bravo-weather", display_name: "Bravo weather", instrument_ids: ["ins-bravo-wx"], host_asset_id: "ast-pc-ops", method: "legacy-script", protocol: "tcp", link_ids: ["link-bravo"], output: "database", output_detail: "postgres telemetry.weather_raw", software: "weather_logger.py", state: "legacy", notes: "Runs from the Task Scheduler." }),
    acq({ id: "acq-st01-seismic", display_name: "ST01 seismic", instrument_ids: ["ins-st01-seis"], host_asset_id: "ast-gw-01", method: "gateway", protocol: "scream", station_code: "ST01", link_ids: ["link-st01", "link-alpha"] }),
    acq({ id: "acq-st04-battery", display_name: "ST04 battery", host_asset_id: "ast-pc-alpha", method: "agent-program", station_code: "ST04", link_ids: ["link-st04"], state: "migrating" }),
  ];
  doc.gateways = [
    { id: "gw-dev-b", display_name: "Office gateway B", host_asset_id: "ast-gw-01", canary_sid: "FDSN:XX_GWB__L_Y_C", link_ids: [], sources: [{ id: "scream", kind: "scream", streams: [{ system_id: "DL2401", stream_id: "ST01Z2", sid: "FDSN:XX_ST01_00_H_H_Z" }, { system_id: "DL2401", stream_id: "ST0100", sid: "FDSN:XX_ST01__L_O_G" }] }, { id: "office-sl", kind: "seedlink", streams: [{ network: "XX", station: "SL01", location: "00", channel: "HHZ", sid: "FDSN:XX_SL01_00_H_H_Z" }], seedlink: { stations: ["XX_SL01", "XX_SL02"], select: ["00HH?"], begin: "2026-12-01T00:00:00Z" } }] },
  ];
  doc.events = [...(doc.events ?? []), { id: "ev-acq-1", at: new Date(Date.now() - 86_400_000).toISOString(), actor: "admin@kaldera.local", object_type: "acquisition", object_id: "acq-st01-tilt", object_name: "//registry.openkaldera.org/acquisitions/acq-st01-tilt", kind: "created", summary: "Recorded ST01 tilt", detail: "", attachment_ids: [], prev_hash: "0".repeat(64), hash: "1".repeat(64) }];
  return doc;
}

function stationsWithComponents(): unknown {
  const raw = structuredClone(FIX["/api/device/v1/stations/status"]) as { stations: Record<string, unknown>[] };
  const seen = new Date(Date.now() - 5000).toISOString();
  raw.stations = [
    ...raw.stations.map((s) =>
      s.station_id === "ST01"
        ? { ...s, last_seen: seen, logs: { level: "info", until: new Date(Date.now() + 14 * 60_000).toISOString() },
            desired_remote_access: { session_id: "ss-0000000000000001", until: new Date(Date.now() + 20 * 60_000).toISOString() },
            remote_access: { state: "connected", session_id: "ss-0000000000000001", until: new Date(Date.now() + 20 * 60_000).toISOString(), host_key: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIEVoQh+I1EjDzNK40DdQOXbEMzghbY5POwbOMUNq0DpS" }, platform: "linux-arm64", components: [{ name: "modbus-tilt", ok: true }, { name: "uplink", ok: true }], programs: [
            { name: "so2-sensor", version: "1.3.0", target: "1.3.0", run: "running", update: "confirmed", restarts: 0, since: seen },
            { name: "tilt-reader", version: "0.4.1", target: "0.4.1", run: "running", restarts: 1, since: seen },
          ] }
        : s,
    ),
    { station_id: "ST04", name: "//registry.openkaldera.org/volcanoes/volcano1/stations/ST04", status: "online", last_seen: seen, pending_bytes: 0, agent_version: "0.2.0", desired_version: 1, channels: [], sample_interval_ms: 1000, platform: "linux-arm64", components: [{ name: "battery-monitor", ok: false, detail: "no reply from 10.10.4.30:502" }],
      programs: [{ name: "so2-sensor", version: "1.2.0", target: "1.3.0", run: "backoff", update: "trial", restarts: 6, detail: "exit status 1: serial port /dev/ttyS1 not found", since: seen }] },
  ];
  return raw;
}

/**
 * The spectral streams of ST01 (16 SSAM bands, Frequency Index, DSAR), with a day of one-minute values that have an
 * hour-long gap, so the spectral page draws data, gaps and the summary.
 */
let spectralStreams = false;
const SPECTRAL_LOCS = [...Array.from({ length: 16 }, (_, i) => ["SS", `UX${i.toString(16).toUpperCase()}`]), ["FI", "UXZ"], ["DS", "UXZ"], ["DR", "UXB"], ["DR", "UXS"]] as const;
function spectralApi(path: string, url: string): Response | null {
  if (!spectralStreams) return null;
  if (path === "/api/fdsnws/v1/streams") {
    const base = FIX["/api/fdsnws/v1/streams"] as { streams: unknown[] };
    const extra = SPECTRAL_LOCS.map(([loc, cha]) => ({ sid: `FDSN:XX_ST01_${loc}_${cha.split("").join("_")}`, network: "XX", station: "ST01", location: loc, channel: cha, kind: "scalar", sample_rate: 1 / 60, sensor: loc === "SS" ? "SSAM band, derived" : "ratio, derived", ...(loc === "SS" ? { gain_unit: "COUNTS" } : loc === "DR" ? { gain: 100, gain_unit: "CM2" } : { gain: 1000, gain_unit: "RATIO" }) }));
    return json({ streams: [...base.streams, ...extra] });
  }
  const q = new URLSearchParams(url.split("?")[1] ?? "");
  const sid = q.get("sid") ?? "";
  const m = /^FDSN:XX_ST01_(SS|FI|DS|DR)_U_X_(.)$/.exec(sid);
  if (path !== "/api/fdsnws/v1/series" || !m) return null;
  const start = Date.parse(q.get("start") ?? "");
  const end = Date.parse(q.get("end") ?? "");
  const step = Math.max(60_000, Math.ceil((end - start) / Number(q.get("max_points") ?? 1440) / 60_000) * 60_000);
  const gap = { start: end - 5 * 3600_000, end: end - 4 * 3600_000 };
  const band = m[1] === "SS" ? parseInt(m[2]!, 16) : 0;
  const value = (t: number) => {
    const x = (t - start) / 3600_000;
    if (m[1] === "FI") return Math.round(-600 + 150 * Math.sin(x / 3));
    if (m[1] === "DS") return Math.round(1200 + 300 * Math.sin(x / 5));
    if (m[1] === "DR") return Math.round((m[2] === "B" ? 400 : 150) * (1 + 0.4 * Math.sin(x / 4)));
    return Math.round(400 * Math.exp(-((band - 6) ** 2) / 18) * (1 + 0.5 * Math.sin(x / 2)) + 5);
  };
  const points = [];
  for (let t = Math.ceil(start / step) * step; t < end; t += step) if (t < gap.start || t >= gap.end) points.push({ t: new Date(t).toISOString(), min: value(t), max: value(t) });
  return json({ sid, kind: "scalar", sample_rate: 1 / 60, start: new Date(start).toISOString(), end: new Date(end).toISOString(), decimated: step > 60_000, points, gaps: [{ start: new Date(gap.start).toISOString(), end: new Date(gap.end).toISOString() }] });
}

/** Remote access: one active grant, one revoked and one expired this week, the platform servers, and a certificate. */
function accessApi(path: string, url = path): Response | null {
  if (!path.startsWith("/api/access/")) return null;
  const at = (min: number) => new Date(Date.now() + min * 60_000).toISOString();
  const g = (id: string, subject: string, issued: number, minutes: number, over: Record<string, unknown> = {}) => ({
    name: `//access.openkaldera.org/grants/${id}`, id, subject, target: "platform-servers", reason: "Replace the failed disk on core-2", fingerprint: "SHA256:Fs1xX54jBr1kaC+grFPwjLed5mCboYoT5XfNuPstQgE",
    serial: "ab00000000000001", key_id: `${subject} ${id}`, principal: "kaladmin", issued_at: at(issued), expires_at: at(issued + minutes), revoked_at: null, ...over,
  });
  const active = g("ag-0000000000000003", "admin@kaldera.local", -20, 60);
  const stationGrant = g("ag-0000000000000004", "admin@kaldera.local", -10, 30, { target: "station:ST01", principal: "kalstation", reason: "Check the tilt digitiser" });
  const session = (station: string, grant: string) => ({
    name: "//access.openkaldera.org/stationSessions/ss-0000000000000001", id: "ss-0000000000000001", station, grant_id: grant, subject: "admin@kaldera.local", reason: "Check the tilt digitiser", hostname: `station-${station.toLowerCase()}`,
    created_at: at(-10), until: at(20), ended_at: null, joins: 1, last_join_at: at(-9), join_key_ids: ["7"], cleaned_at: null, state: "active",
  });
  // The list is always asked for one station; the same path without a query is opening a session.
  if (path === "/api/access/v1/access/station-sessions" && url.includes("?")) return json({ sessions: url.includes("station=ST01") ? [session("ST01", stationGrant.id)] : [] });
  if (path === "/api/access/v1/access/grants")
    return json({ grants: [stationGrant, active, g("ag-0000000000000002", "ana@kaldera.local", -1500, 240, { revoked_at: at(-1440), revoked_by: "admin@kaldera.local" }), g("ag-0000000000000001", "budi@kaldera.local", -4000, 120)] });
  if (path === "/api/access/v1/access/targets")
    return json({ targets: [{ name: "//access.openkaldera.org/targets/platform-servers", id: "platform-servers", label: "Platform servers", hosts: ["core-1.office.example.lan", "core-2.office.example.lan"] }], principal: "kaladmin", duration_minutes: { min: 15, max: 480, default: 60 }, fresh_session_minutes: 15, stations: { enabled: true, principal: "kalstation", duration_minutes: { min: 5, max: 120, default: 30 } } });
  if (path.startsWith("/api/access/v1/access/station-sessions/") && path.endsWith("/end"))
    return json({ session: { ...session("ST01", stationGrant.id), ended_at: at(0), ended_by: "admin@kaldera.local", state: "ended" } });
  if (path === "/api/access/v1/access/station-sessions")
    return json({ session: session("ST04", "ag-0000000000000005"), grant: { ...stationGrant, name: "//access.openkaldera.org/grants/ag-0000000000000005", id: "ag-0000000000000005", target: "station:ST04" }, certificate: "ssh-ed25519-cert-v01@openssh.com AAAAIHNzaC1lZDI1NTE5LWNlcnQtdjAxQG9wZW5zc2guY29tAAAAI admin@kaldera.local",
      known_hosts_line: "station-st04,station-st04.ts.office.example.lan ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIEVoQh+I1EjDzNK40DdQOXbEMzghbY5POwbOMUNq0DpS", ssh_command: "ssh -i ~/.ssh/id_ed25519 -o CertificateFile=~/.ssh/id_ed25519-cert.pub kalstation@station-st04", login: "kalstation", hostname: "station-st04", expires_at: at(20) });
  if (path === "/api/access/v1/access/ssh-certificates")
    return json({ grant: active, certificate: "ssh-ed25519-cert-v01@openssh.com AAAAIHNzaC1lZDI1NTE5LWNlcnQtdjAxQG9wZW5zc2guY29tAAAAI admin@kaldera.local", known_hosts_line: "@cert-authority * ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIEVoQh+I1EjDzNK40DdQOXbEMzghbY5POwbOMUNq0DpS", ssh_command: "ssh -i ~/.ssh/id_ed25519 -o CertificateFile=~/.ssh/id_ed25519-cert.pub kaladmin@core-1.office.example.lan", login: "kaladmin", hosts: ["core-1.office.example.lan", "core-2.office.example.lan"], expires_at: active.expires_at });
  return null;
}

// workbench
function workbenchApi(path: string, url: string): Response | null {
  const q = new URLSearchParams(url.split("?")[1] ?? "");
  const sid = q.get("sid") ?? "";
  if (path === "/api/fdsnws/v1/response") {
    const comp = sid.slice(-1);
    return json({ sid, network: "XX", station: "ST01", location: "00", channel: `HH${comp}`, sample_rate: 100, azimuth_deg: comp === "E" ? 90 : 0, dip_deg: comp === "Z" ? -90 : 0, latitude: -7.54, longitude: 100.44, elevation_m: 1200, sensitivity: null,
      response: { input_units: "M/S", sensitivity: 8e8, frequency: 1, stages: [{ kind: "paz", name: "Broadband 120 s", input_units: "M/S", output_units: "V", gain: 754.3, gain_frequency: 1, transfer: "LAPLACE (RADIANS/SECOND)", normalization_factor: 98656.828, normalization_frequency: 1, zeros: [[0, 0], [0, 0]], poles: [[-0.037, 0.037], [-0.037, -0.037], [-222.1, 222.1], [-222.1, -222.1]] }, { kind: "gain", name: "Datalogger", input_units: "V", output_units: "COUNTS", gain: 1060586.0, gain_frequency: 1 }] } });
  }
  if (path === "/api/fdsnws/v1/waveform") {
    const start = Date.parse(q.get("start") ?? "");
    const end = Date.parse(q.get("end") ?? "");
    const n = Math.max(0, Math.min(360_000, Math.round((end - start) / 10)));
    const samples = Int32Array.from({ length: n }, (_, i) => Math.round(4000 * Math.sin(i / 7) * Math.exp(-(((i - n / 2) / (n / 8)) ** 2)) + 200 * Math.sin(i * 1.3)));
    return new Response(encodeWaveform([{ startMs: start, sampleRate: 100, samples }]), { status: 200, headers: { "Content-Type": "application/vnd.kaldera.waveform" } });
  }
  return null;
}
// end workbench

// station noise: one healthy, one noisy, one dead and one channel without a response
function noiseApi(path: string): Response | null {
  if (!path.startsWith("/api/qc/v1/qc/noise")) return null;
  if (path === "/api/qc/v1/qc/noise/backfill") {
    const job = (id: number, state: string, done: number) => ({ id, days: 7, from: new Date(Date.now() - 8 * 86_400_000).toISOString(), to: new Date(Date.now() - 86_400_000).toISOString(), state, requested_by: "user:operator@example.org", requested_at: new Date(Date.now() - id * 3600_000).toISOString(), channels: 12, channels_done: done, cursor: "FDSN:XX_ST03_00_H_H_Z", cursor_at: new Date(Date.now() - 4 * 86_400_000).toISOString(), segments: done * 336 });
    return json({ enabled: true, max_days: 30, jobs: [job(2, "running", 5), job(9, "done", 12)] });
  }
  const periods = Array.from({ length: 125 }, (_, i) => 2 ** ((i - 60) / 8));
  const g = (f: (p: number) => number | null) => periods.map(f);
  const nlnm = g((p) => (p >= 0.1 ? -168 + 10 * Math.log10(p) : null));
  const nhnm = g((p) => (p >= 0.1 ? -95 + 5 * Math.log10(p) : null));
  const curve = (off: number) => g((p) => (p >= 0.03 && p <= 150 ? -140 + off + 8 * Math.log10(p) : null));
  const bands = [{ name: "cultural", min_period_s: 0.1, max_period_s: 1 }, { name: "microseism-secondary", min_period_s: 2, max_period_s: 8 }, { name: "microseism-primary", min_period_s: 10, max_period_s: 20 }];
  const summary = (off: number) => ({ segments: 48, median: curve(off), mode: curve(off), p10: curve(off - 4), p90: curve(off + 4), nlnm_distance_db: 28 + off, below_nlnm_pct: 0, above_nhnm_pct: 0, bands: [{ name: "cultural", db: -130 + off }, { name: "microseism-secondary", db: -138 + off }, { name: "microseism-primary", db: -150 + off }] });
  const flag = (kind: string, severity: string) => [{ kind, severity, since: new Date(Date.now() - 7200_000).toISOString(), detail: "median PSD outside the noise models at 60% of periods over 6 h" }];
  const channels = [
    { sid: "FDSN:XX_ST01_00_H_H_Z", response: "full", units: "M/S", flags: [], ...summary(0) },
    { sid: "FDSN:XX_ST01_00_H_H_N", response: "full", units: "M/S", flags: flag("psd-noisy", "warning"), ...summary(40) },
    { sid: "FDSN:XX_ST03_00_H_H_Z", response: "full", units: "M/S", flags: flag("psd-dead", "fault"), ...summary(-45) },
    { sid: "FDSN:XX_ST04_00_H_H_Z", response: "none", flags: [], ...summary(0), segments: 0, nlnm_distance_db: null },
  ];
  const base = { periods, nlnm, nhnm, db_min: -200, db_max: -50, bands };
  if (path === "/api/qc/v1/qc/noise") return json({ ...base, at: new Date().toISOString(), hours: 24, channels });
  return json({
    ...base, sid: "FDSN:XX_ST01_00_H_H_Z", from: new Date(Date.now() - 7 * 86_400_000).toISOString(), to: new Date().toISOString(), summary: summary(0),
    histogram: periods.map((p) => (p >= 0.03 && p <= 150 ? { o: 55, c: [2, 9, 20, 12, 5] } : { o: 0, c: [] })),
    time_of_day: Array.from({ length: 48 }, (_, h) => curve(h >= 2 && h < 22 ? 6 : 0)),
    band_series: Array.from({ length: 48 }, (_, i) => ({ start: new Date(Date.now() - (48 - i) * 1800_000).toISOString(), db: [-130 + (i % 24 < 12 ? 6 : 0), -138, -150] })),
    status: { sid: "FDSN:XX_ST01_00_H_H_Z", response: "full", units: "M/S", nlnm_distance_db: 28, below_nlnm_pct: 0, above_nhnm_pct: 0, flags: [] },
    live: null,
  });
}

const AUDIT: [service: string, actor: string, action: string, target: string, detail?: string, via?: string][] = [
  ["iam", "admin", "session.created", "//iam.openkaldera.org/users/admin@kaldera.local", "method=totp from=10.0.4.12"],
  ["alarms", "ana", "alarm.acknowledge", "alarms/al-204"],
  ["iam", "budi", "session.created", "//iam.openkaldera.org/users/budi@kaldera.local", "method=password from=10.0.4.31 failed_before=1"],
  ["iam", "", "session.failed", "//iam.openkaldera.org/users/budi@kaldera.local", "reason=password from=10.0.4.31"],
  ["events", "ana", "event_type.update", "event-types/vt", "version=4"],
  ["obslog", "budi", "report.sign", "reports/rpt-31"],
  ["events", "ana", "catalogue.archive", "/v1/catalogues/swarm/archive", "", "service:assistant"],
  ["iam", "", "session.blocked", "//iam.openkaldera.org/users/guest@kaldera.local", "failed=10 minutes=15 from=203.0.113.9"],
  ["iam", "", "session.failed", "//iam.openkaldera.org/users/guest@kaldera.local", "reason=password from=203.0.113.9"],
  ["gas", "admin", "instrument.update", "instruments/doas-1", "version=2"],
  ["iam", "", "session.failed", "unknown account", "reason=password from=203.0.113.9"],
  ["access", "ana", "station_session.open", "stations/ST03", "minutes=30"],
  ["iam", "admin", "session.revoked", "//iam.openkaldera.org/users/guest@kaldera.local", "sessions=1 from=203.0.113.9"],
  ["iam", "ana", "session.ended", "//iam.openkaldera.org/users/ana@kaldera.local", "from=10.0.4.18"],
  ["iam", "admin", "binding.set", "//registry.openkaldera.org/volcanoes/volcano1", "analyst to user:ana@kaldera.local"],
  ["iam", "admin", "user.create", "//iam.openkaldera.org/users/budi@kaldera.local"],
  ["iam", "admin", "token.issue", "//iam.openkaldera.org/services/detector", "until 2027-06-01T00:00:00Z"],
];

/** Two weeks of the audit trail, filtered as IAM does. */
function auditLog(url: string) {
  const q = new URLSearchParams(url.split("?")[1] ?? "");
  const now = Date.now();
  const all = Array.from({ length: 48 }, (_, i) => {
    const [service, who, action, target, detail = "", via] = AUDIT[i % AUDIT.length]!;
    return { at: new Date(now - (i * 6.5 + 0.2) * 3600_000).toISOString(), service, actor: who ? `//iam.openkaldera.org/users/${who}@kaldera.local` : "anonymous", via, action, target, detail };
  });
  const [service, actor, action] = [q.get("service"), q.get("actor"), q.get("action")];
  const inService = all.filter((e) => !service || e.service === service);
  const events = inService.filter((e) => (!actor || e.actor === actor) && (!action || e.action === action || (action.endsWith(".*") && e.action.startsWith(action.slice(0, -1)))));
  const names = (list: string[]) => [...new Set(list)].sort();
  const offset = Number(q.get("offset") ?? 0);
  return { events: events.slice(offset, offset + Number(q.get("limit") ?? 100)), total: events.length, services: names(all.map((e) => e.service)), actors: names(inService.map((e) => e.actor)), actions: names(inService.map((e) => e.action)) };
}

function respond(url: string, init?: RequestInit): Response {
  const path = url.split("?")[0]!;
  const boards = boardsApi(url, init) ?? (correlateScene ? measurementsApi(url) : null);
  if (boards) return boards;
  const noise = noiseApi(path);
  if (noise) return noise;
  const workbench = workbenchApi(path, url);
  if (workbench) return workbench;
  const volcano = twinVolcanoApi(url);
  if (volcano) return volcano;
  const lahar = laharApi(url);
  if (lahar) return lahar;
  const gas = gasApi(url);
  if (gas) return gas;
  // infrasound
  const recordings = recordingsApi(url);
  if (recordings) return recordings;
  const dome = domeApi(url);
  if (dome) return dome;
  const infrasound = infrasoundApi(url);
  if (infrasound) return infrasound;
  // end infrasound
  if (path === "/api/events/v1/hazard-zones/volcano1")
    return json({ scope: "volcano1", version: 2, updated_by: "reviewer@example.org", updated_at: "2026-02-01T03:00:00Z", note: "", doc: hazardZones.scopes.volcano1 });
  if (path === "/api/events/v1/eruptions" || path === "/api/events/v1/eruption-notes") return json(eruptionAnswers(eruptionScene, Date.now())[path]);
  const thermal = thermalApi(url);
  if (thermal) return thermal;
  if (path.startsWith("/api/similarity/")) return similarityApi(url)!;
  const forecast = forecastApi(url);
  if (forecast) return forecast;
  const asl = aslApi(url);
  if (asl) return asl;
  const aviation = aviationApi(url);
  if (aviation) return aviation;
  const obslog = obslogApi(url);
  if (obslog) return obslog;
  const assistant = assistantApi(url);
  if (assistant) return assistant;
  const alarms = alarmsApi(url);
  if (alarms) return alarms;
  const fleet = fleetApi(path);
  if (fleet) return fleet;
  const remote = accessApi(path, url);
  if (remote) return remote;
  const logs = logsApi(path, url);
  if (logs) return logs;
  const ev = eventsApi(path, url);
  if (ev) return ev;
  const spectral = spectralApi(path, url);
  if (spectral) return spectral;
  if (path === "/api/health/v1/health") return json(faultyHealth());
  if (path === "/api/health/v1/incidents/history") return json(faultyHistory());
  if (path === "/api/health/v1/health/versions") {
    const v = (service: string, state: string, release = "1.4.0", commit = "9f1c2e7a4b3d5c6e") => ({ service, layer: "applications", release, commit, inputs: "", read_at: new Date(Date.now() - 20_000).toISOString(), answered: state !== "unreachable", state });
    return json({ at: new Date().toISOString(), release: "1.4.0", services: [v("ingest", "current"), v("qc", "carried", "1.4.0", "1a2b3c4d5e6f"), v("asl", "skewed", "1.3.2"), v("thermal", "unreachable", "1.3.2"), { ...v("mlpicker", "unknown", "", ""), read_at: undefined, answered: false }] });
  }
  if (path === "/api/qc/v1/qc/streams") return json(faultyQc());
  if (path === "/api/qc/v1/settings") return json(qcSettings);
  if (path === "/api/deformation/v1/settings") return json(deformationSettings);
  if (path === "/api/health/v1/settings") return json(healthSettings);
  if (path === "/api/fdsnws/fdsnws/station/1/query") return new Response(stationXml, { status: 200, headers: { "Content-Type": "application/xml" } });
  if (path === "/api/iam/v1/service-tokens") {
    const at = (sec: number) => new Date(Date.now() - sec * 1000).toISOString();
    return json({ tokens: [
      { id: "st-3", subject: "ST03", kind: "device", principal: "device:ST03", issued_by: "user:admin@kaldera.local", issued_at: at(600), expires_at: at(-1200) },
      { id: "st-2", subject: "rsam", kind: "service", principal: "service:rsam", issued_by: "user:admin@kaldera.local", issued_at: at(86400), expires_at: at(-86400 * 30) },
      { id: "st-1", subject: "revoke-test", kind: "service", principal: "service:revoke-test", issued_by: "user:admin@kaldera.local", issued_at: at(7200), expires_at: at(-3600), revoked_at: at(7000), revoked_by: "user:admin@kaldera.local" },
    ] });
  }
  // Platform settings, with a notice so the frame's banner is checked too.
  if (path === "/api/iam/v1/settings" || path === "/api/iam/v1/settings/public")
    return json({ version: 3, updated_at: new Date(Date.now() - 86_400_000).toISOString(), updated_by: "admin@kaldera.local", settings: {
      observatory: { name: "Sample Volcano Observatory", short_name: "Sample Observatory" }, defaults: { language: "", time_zone: "Asia/Jakarta", theme: "system" },
      support: { name: "Platform desk", email: "desk@example.org", phone: "+62 274 555 0100", url: "https://example.org/help" }, notice: { text: "Maintenance on Saturday 08:00 WIB", tone: "info" } } });
  // Groups: interns with a membership ending this week and one without an end, guests, and the presets.
  // mfa
  // Two-step sign-in: a passkey and the authenticator app enrolled, the second step at sign-in, and a step-up.
  if (path === "/api/iam/v1/me/mfa") {
    const day = 86_400_000;
    return json({ enrolled: true, required: true, policy: "optional", recent: false, passkeys_available: true, recovery_codes_remaining: 2, totp: null, passkeys: [
      { id: "pk-1", name: "YubiKey 5", created_at: new Date(Date.now() - 40 * day).toISOString(), last_used_at: new Date(Date.now() - 3600_000).toISOString(), synced: false },
      { id: "pk-2", name: "Office laptop", created_at: new Date(Date.now() - 5 * day).toISOString(), last_used_at: null, synced: true },
    ] });
  }
  if (path === "/api/iam/v1/me/mfa/totp/options") return json({ challenge_id: "c-totp", secret: "JBSWY3DPEHPK3PXP", uri: "otpauth://totp/kaldera:admin@kaldera.local?secret=JBSWY3DPEHPK3PXP&issuer=kaldera" });
  if (path === "/api/iam/v1/auth/login") return json({ mfa: String(init?.body).includes("temporary") ? "password" : "verify", ticket: "tk", ticket_expires_at: new Date(Date.now() + 600_000).toISOString(), methods: ["webauthn", "totp", "recovery"] });
  if (path === "/api/iam/v1/auth/password") return json({ mfa: "verify", ticket: "t2", ticket_expires_at: new Date(Date.now() + 600_000).toISOString(), methods: ["totp"] });
  if (/^\/api\/iam\/v1\/users\/[^/]+\/password\/reset$/.test(path)) return json({ password: "k7mq-2vtx-9hsd-4wbn", expires_at: new Date(Date.now() + 72 * 3_600_000).toISOString() });
  if (path === "/api/iam/v1/auth/mfa/challenge") return json({ challenge_id: "c-step", methods: ["totp", "recovery"], webauthn: null });
  // end mfa
  if (path === "/api/iam/v1/me" && meApps) return json({ principal: "user:intern@kaldera.local", name: "//iam.openkaldera.org/users/intern@kaldera.local", subject: "intern@kaldera.local", kind: "user", apps: meApps, groups: ["g-interns"], expires_at: new Date(Date.now() + 3600_000).toISOString() });
  // The signed-in administrator may do everything asked.
  if (path === "/api/iam/v1/me/permissions") {
    const q = new URLSearchParams(url.split("?")[1] ?? "");
    return json({ results: q.getAll("resource").flatMap((resource) => q.getAll("permission").map((permission) => ({ resource, permission, allowed: true }))) });
  }
  // Who has access: an owner given here, a group's members, and viewers inherited from the platform.
  if (path === "/api/iam/v1/bindings" && url.includes("resource=")) {
    const resource = new URLSearchParams(url.split("?")[1] ?? "").get("resource") ?? "";
    const until = new Date(Date.now() + 10 * 86_400_000).toISOString();
    return json({ resource, grants: [
      { principal: "user:ana@kaldera.local", roles: ["owner", "operator", "viewer"], source: { resource, object: "x", role: "owner", inherited: false } },
      { principal: "group:g-interns", roles: ["viewer"], valid_until: until, source: { resource, object: "x", role: "viewer", inherited: false } },
      { principal: "user:intern@kaldera.local", roles: ["viewer"], valid_until: until, source: { resource, object: "x", role: "viewer", group: "group:g-interns", inherited: false } },
      { principal: "user:admin@kaldera.local", roles: ["owner", "operator", "viewer"], source: { resource: "//iam.openkaldera.org/platform", object: "platform:kaldera", role: "admin", inherited: true } },
      { principal: "user:*", roles: ["viewer"], source: { resource: "//iam.openkaldera.org/platform", object: "platform:kaldera", role: "viewer", inherited: true } },
    ] });
  }
  if (path === "/api/iam/v1/bindings" && url.includes("principal=")) {
    const principal = new URLSearchParams(url.split("?")[1] ?? "").get("principal") ?? "";
    return json({ principal, bindings: [
      { resource: "//iam.openkaldera.org/platform", role: principal.startsWith("group:") ? "viewer" : "admin", principal },
      { resource: "//events.openkaldera.org/catalogues/main", role: "reviewer", principal, valid_until: new Date(Date.now() + 5 * 86_400_000).toISOString() },
      { resource: "//registry.openkaldera.org/volcanoes/volcano1/stations/ST01", role: "operator", principal: "group:g-interns" },
    ] });
  }
  if (path === "/api/iam/v1/users" && init?.method === "POST") return json({ email: "new@kaldera.local", password: "p4hd-8xkn-2mwq-6tcz", password_expires_at: new Date(Date.now() + 72 * 3_600_000).toISOString() });
  if (path === "/api/iam/v1/users") {
    const base = FIX["/api/iam/v1/users"] as { users: unknown[] };
    return json({ users: [...base.users.map((u) => ({ ...(u as object), mfa_enrolled: true })), { name: "//iam.openkaldera.org/users/intern@kaldera.local", principal: "user:intern@kaldera.local", email: "intern@kaldera.local", display_name: "Intern", disabled: false, expires_at: new Date(Date.now() + 5 * 86_400_000).toISOString(), created_at: new Date(Date.now() - 30 * 86_400_000).toISOString() }] });
  }
  if (/^\/api\/iam\/v1\/users\/[^/]+\/sessions$/.test(path)) {
    const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
    const row = (id: string, start: number, seen: number, method: string, ip: string, user_agent: string, current = false) => ({
      id: `ss-${id}`, created_at: ago(start), last_seen_at: ago(seen), expires_at: ago(start - 480), method, ip, user_agent, current,
    });
    return json({ sessions: [
      row("1", 95, 0, "webauthn", "10.0.4.12", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36", true),
      row("2", 210, 12, "totp", "10.0.4.57", "Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36"),
      row("3", 40, 3, "password", "203.0.113.9", "curl/8.7.1"),
    ] });
  }
  if (path === "/api/iam/v1/check") {
    const q = new URLSearchParams(url.split("?")[1] ?? "");
    const resource = q.get("resource") ?? "";
    return json({ principal: q.get("principal") ?? "user:admin@kaldera.local", permission: q.get("permission"), resource, relation: "precise_location_reader", object: `site:${resource.split("/").pop()}`, allowed: true });
  }
  if (path.startsWith("/api/iam/v1/groups") || path === "/api/iam/v1/presets") {
    const day = 86_400_000;
    const interns = { name: "//iam.openkaldera.org/groups/g-interns", id: "g-interns", display_name: "Interns 2026/2", description: "Semester interns: picking practice in their own catalogue.",
      members: [{ user: "intern@kaldera.local", expires_at: new Date(Date.now() + 3 * day).toISOString() }, { user: "admin@kaldera.local", expires_at: null }] };
    const guests = { name: "//iam.openkaldera.org/groups/g-guests", id: "g-guests", display_name: "Guests", description: "", members: [] };
    if (path === "/api/iam/v1/presets")
      return json({ presets: [
        { id: "viewer", display_name: "Viewer", description: "Reads every station and the official catalogue; every app.", bindings: [{ role: "viewer", resource: "//iam.openkaldera.org/platform" }, { role: "viewer", resource: "//events.openkaldera.org/catalogues/main" }, { role: "app_user", resource: "//iam.openkaldera.org/platform" }] },
        { id: "guest", display_name: "Guest", description: "A few public-facing apps; data of listed stations, or none.", bindings: [{ role: "app_user", resource: "//iam.openkaldera.org/apps/cameras" }, { role: "app_user", resource: "//iam.openkaldera.org/apps/help" }, { role: "viewer", param: "stations", type: "station" }] },
        { id: "intern", display_name: "Intern", description: "Reads every station; picker and network.", bindings: [{ role: "app_user", resource: "//iam.openkaldera.org/apps/picker" }, { role: "viewer", resource: "//iam.openkaldera.org/platform" }] },
      ] });
    if (path === "/api/iam/v1/groups") return json({ groups: [interns, guests] });
    if (path === "/api/iam/v1/groups/g-interns") return json(interns);
  }
  // ST01's hourly GNSS RINEX: the stream, its files, and two missing hours.
  if (path === "/api/fdsnws/v1/streams") {
    const base = FIX["/api/fdsnws/v1/streams"] as { streams: unknown[] };
    return json({ streams: [...base.streams, { sid: "FDSN:XX_ST01_GN_R_Y_X", network: "XX", station: "ST01", location: "GN", channel: "RYX", kind: "file", sample_rate: 0, sensor: "GNSS receiver (RINEX 3, hourly)" }] });
  }
  // Cameras: two still streams and a clip stream at ST01, and two live feeds (one at ST01, one at a post).
  if (path === "/api/data/v1/segments/streams") return json({ streams: cameraStreams() });
  if (path === "/api/live/v1/settings") return json({ warm_per_site: 2, offline_warn_minutes: 10, page_sessions: 6 });
  if (path === "/api/live/v1/feeds/health")
    return json({
      window_hours: 24,
      offline_warn_minutes: 10,
      keyframe_limit_ms: 2000,
      feeds: [
        { id: "st01-crater", warm: true, warm_held: true, kbps: 1100, sub_kbps: 250, offline_since: null, sessions: 12, failed: 0, first_frame_p50_ms: 240, first_frame_p95_ms: 900, warm_first_frame_p50_ms: 240, cold_first_frame_p50_ms: null, stalls_per_min: 0.1, freeze_pct: 0.4, rtt_ms: 35, fps: 5, width: 1280, height: 720, keyframe_ms: 1000, keyframe_slow: false, hls_sessions: 2 },
        { id: "alpha-crater", warm: false, warm_held: false, kbps: 800, sub_kbps: null, offline_since: null, sessions: 3, failed: 1, first_frame_p50_ms: 3100, first_frame_p95_ms: 4200, warm_first_frame_p50_ms: null, cold_first_frame_p50_ms: 3100, stalls_per_min: 1.5, freeze_pct: 6, rtt_ms: 420, fps: 5, width: 640, height: 360, keyframe_ms: 4000, keyframe_slow: true, hls_sessions: 0 },
      ],
    });
  if (path === "/api/live/v1/feeds")
    return json({
      relay: "ok",
      feeds: [
        { name: "//live.openkaldera.org/feeds/st01-crater", id: "st01-crater", site_id: "site-st01", label: "Crater, live", path: "live/st01-crater", state: { ready: false, viewers: 0 } },
        { name: "//live.openkaldera.org/feeds/alpha-crater", id: "alpha-crater", site_id: "site-pos-alpha", label: "Alpha crater view", path: "live/alpha-crater", state: { ready: true, viewers: 1 } },
      ],
    });
  if (path === "/api/data/v1/segments/histogram" || path === "/api/data/v1/segments/usage") {
    const q = new URLSearchParams(url.split("?")[1] ?? "");
    const step = Number(q.get("bucket_s") || 3600) * 1000;
    const from = Math.ceil(Date.parse(q.get("from") ?? "") / step) * step;
    const to = Date.parse(q.get("to") ?? "");
    const buckets: { start: string; files: string; bytes: string }[] = [];
    for (let t = from; t < to && buckets.length < 200; t += step) if ((t / step) % 5) buckets.push({ start: new Date(t).toISOString(), files: String((t / step) % 7), bytes: "1000" });
    if (path.endsWith("/histogram")) return json({ sid: q.get("sid"), bucket_s: step / 1000, buckets });
    return json({ bucket_s: step / 1000, streams: q.getAll("sid").map((sid) => ({ sid, files: "40", bytes: "400000", buckets: q.get("bucket_s") ? buckets : [] })) });
  }
  if (path === "/api/data/v1/segments" && (url.includes("_CM_") || url.includes("_CV_"))) {
    const q = new URLSearchParams(url.split("?")[1] ?? "");
    const to = Date.parse(q.get("to") ?? "");
    const limit = Math.min(Number(q.get("limit") || 60), 60);
    return json({ segments: Array.from({ length: limit }, (_, i) => ({ sid: q.getAll("sid")[i % q.getAll("sid").length], start: new Date(to - (i + 1) * 60_000).toISOString(), end: new Date(to - i * 60_000).toISOString(), format: "jpeg", size: "30000", sha256: String(i).padStart(64, "c"), key: "", producer: "ST01", received_at: null })), more: false });
  }
  if (path === "/api/data/v1/segments/completeness" || path === "/api/data/v1/segments") {
    const q = new URLSearchParams(url.split("?")[1] ?? "");
    const from = Date.parse(q.get("from") ?? "");
    const to = Date.parse(q.get("to") ?? "");
    const hours: number[] = [];
    for (let t = from; t < to; t += 3600_000) hours.push(t);
    const missing = hours.slice(3, 5);
    if (path.endsWith("/completeness")) return json({ sid: q.get("sid"), interval_s: 3600, expected: hours.length, present: hours.length - missing.length, missing: missing.map((t) => new Date(t).toISOString()) });
    return json({ sid: q.get("sid"), segments: hours.filter((t) => !missing.includes(t)).map((t, i) => ({ sid: q.get("sid"), start: new Date(t).toISOString(), end: new Date(t + 3600_000).toISOString(), format: "rinex3-obs", size: String(180_000 + i), sha256: String(i).padStart(64, "f"), key: "", producer: "ST01", received_at: new Date(t + 3600_000 + 90_000).toISOString() })) });
  }
  // Two weeks of registry changes, so the audit activity summary has something to draw.
  if (path === "/api/registry/v1/changes") {
    const now = Date.now();
    const kinds = ["create", "update", "transition", "maintenance"];
    const actors = ["admin@kaldera.local", "ana@kaldera.local", "budi@kaldera.local"];
    return json({ events: Array.from({ length: 24 }, (_, i) => ({ id: `ev-${i}`, at: new Date(now - (i * 13 + 2) * 3600_000).toISOString(), actor: actors[i % 3], object_type: "asset", object_id: "ast-srv-01", object_name: "//registry.openkaldera.org/assets/ast-srv-01", kind: kinds[i % 4], summary: `Change ${i}`, detail: "", attachment_ids: [], prev_hash: "0".repeat(64), hash: String(i).padStart(64, "a") })) });
  }
  if (path === "/api/iam/v1/audit/integrity") return json({ status: "intact", checked_at: new Date(Date.now() - 12 * 60_000).toISOString(), entries: 18_204, seq: 18_204, seal: "9f2c".repeat(16), found: 0, accepted: 0, problems: [] });
  if (path === "/api/iam/v1/audit") return json(auditLog(url));
  if (path === "/api/qc/v1/qc/soh") return new Response(sohHistory(), { status: 200, headers: { "Content-Type": "application/x-ndjson" } });
  if (path === "/api/qc/v1/qc/minutes") return new Response(qcMinutes(), { status: 200, headers: { "Content-Type": "application/x-ndjson" } });
  if (path === "/api/device/v1/gateways") return json(faultyGateways());
  if (path === "/api/registry/v1/network") return json(withAcquisitions());
  if (path === "/api/registry/v1/inventory") return json(inventoryFixture);
  if (path === "/api/device/v1/stations/status") return json(stationsWithComponents());
  if (path in FIX && FIX[path] !== null) return new Response(JSON.stringify(FIX[path]), { status: 200, headers: { "Content-Type": "application/json" } });
  // Series and exports have no data in tests: the chart shows its empty state.
  if (path.startsWith("/api/fdsnws/v1/series")) return new Response(null, { status: 204 });
  // Readiness: Projector not ready (its store is down), Registry restarting, so Service health shows both.
  if (path === "/api/projector/readyz") return new Response("not ready: clickhouse: dial tcp 10.0.0.9:8123: connect: connection refused", { status: 503 });
  if (path === "/api/registry/readyz") return new Response("shutting down", { status: 503 });
  if (path.endsWith("/readyz")) return new Response("ok", { status: 200 });
  if (path.endsWith("/healthz")) return new Response("ok", { status: 200 });
  // The live feed: one record per requested stream, then the stream stays open (heartbeat only).
  if (path === "/api/seedlink/v1/live") {
    const sids = new URLSearchParams(url.split("?")[1] ?? "").getAll("sid");
    const start = new Date(Date.now() - 4000).toISOString();
    const body = sids.map((sid, i) => `event: record\ndata: ${JSON.stringify({ seq: i + 1, sid, start, sample_rate: 100, samples: Array.from({ length: 300 }, (_, k) => Math.round(Math.sin(k / 5) * 500)) })}\n\n`).join("") + ": ping\n\n";
    const stream = new ReadableStream<Uint8Array>({ start: (c) => c.enqueue(new TextEncoder().encode(body)) });
    return new Response(stream, { status: 200, headers: { "Content-Type": "text/event-stream" } });
  }
  if (path.startsWith("/api/data/v1/observations")) return json({ station_id: "ST01", channel_id: "tilt-x", count: 0, items: [] });
  if (path.startsWith("/api/data/v1/channels/")) return json(FIX["/api/data/v1/channels/ST01/tilt-x/gaps"]);
  if (path.startsWith("/api/device/v1/stations/") && path.endsWith("/desired-state")) return json(FIX["/api/device/v1/stations/ST01/desired-state"]);
  return new Response(JSON.stringify({ error: "not found" }), { status: 404, headers: { "Content-Type": "application/json" } });
}
function cameraStreams() {
  const now = Date.now();
  const latest = (ago: number, sha: string) => ({ start: new Date(now - ago * 1000).toISOString(), sha256: sha.padStart(64, "a"), size: "30000" });
  const base = { network: "XX", station: "ST01", restricted: false, files: "800", bytes: "24000000", files_24h: "700", bytes_24h: "21000000", first: new Date(now - 7 * 86_400_000).toISOString() };
  return [
    { ...base, sid: "FDSN:XX_ST01_CM_Y_I_V", kind: "image", format: "jpeg", segment_seconds: 30, sensor: "Crater camera, visible", latest: latest(40, "1") },
    { ...base, sid: "FDSN:XX_ST01_CT_Y_I_T", kind: "image", format: "jpeg", segment_seconds: 60, sensor: "Crater camera, thermal", latest: latest(900, "2") },
    { ...base, sid: "FDSN:XX_ST01_CV_Y_V_V", kind: "video", format: "mp4", segment_seconds: 300, sensor: "Crater camera, recorded clips", latest: latest(200, "3") },
  ];
}
const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { "Content-Type": "application/json" } });

async function check(path: string, before?: () => Promise<void>) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, refetchInterval: false } } });
  const { container } = render(
    <QueryClientProvider client={qc}>
      <SessionProvider>
        <MemoryRouter initialEntries={[path]}>
          <ConsoleApp config={{ apps: FIRST_PARTY_APPS, region: REGION, projects: PROJECTS, appStore: new MemoryAppStore() }} />
        </MemoryRouter>
      </SessionProvider>
    </QueryClientProvider>,
  );
  // Wait for the page (lazy route and its data) to render its heading and finish loading.
  await screen.findByRole("heading", { level: 1 }, { timeout: 30_000 });
  await waitFor(() => expect(container.querySelector('[aria-busy="true"], [data-loading="true"]')).toBeNull(), { timeout: 30_000 });
  await before?.();
  // An app that threw is caught by the shell's boundary, which renders its own h1: that must fail the check.
  const crashed = container.querySelector("[data-app-crash]")?.textContent ?? null;
  const h1s = container.querySelectorAll("h1");
  const results = await axe.run(container, {
    runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] },
    rules: { "color-contrast": { enabled: false }, region: { enabled: false } },
    // Framed pages (third-party apps, the notebook hub) are other origins, audited on their own.
    iframes: false,
  });
  const violations = results.violations.map((v) => `${v.id}: ${v.help} → ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(" | ")}`);
  cleanup();
  qc.clear();
  return { h1s: h1s.length, violations, passes: results.passes.length, crashed };
}

const PAGES = [
  "/",
  "/overview",
  "/overview?wall=1",
  "/network",
  "/network/sites/site-kantor-main",
  "/network/sites/site-pos-alpha",
  "/network/sites/site-st01",
  "/network/sites/site-kantor-server",
  "/network/sites/site-st01?tab=access",
  "/network/volcanoes/volcano1",
  "/assets/ast-srv-01",
  "/assets/ast-tilt-st01",
  "/facilities",
  "/facilities/posts",
  "/facilities/buildings",
  "/assets",
  "/stations",
  "/stations/agents",
  "/stations/inventory",
  "/stations/noise",
  "/stations/ST01?tab=noise",
  "/stations/ST01",
  "/stations/ST03",
  "/stations/ST04",
  "/data?station=ST01&channel=tilt-x",
  "/surveys",
  "/surveys/readings",
  "/audit",
  "/assistant",
  "/assistant/c/cv-overnight",
  "/assistant/usage",
  "/assistant/settings",
  "/assistant/settings?tab=data",
  "/assistant/settings?tab=limits",
  "/services",
  "/services/versions",
  "/apps",
  "/catalog",
  "/access",
  "/access/users",
  "/access/users/admin%40kaldera.local",
  "/access/tokens",
  "/access/bindings",
  "/access/bindings?by=principal&principal=user%3Aintern%40kaldera.local",
  "/access/presets",
  "/access/check",
  "/access/apps",
  "/access/audit",
  "/access/remote",
  "/access/remote?tab=grants",
  "/access/remote?tab=who",
  "/access/groups",
  "/access/groups/g-interns",
  "/access/users/intern%40kaldera.local",
  // mfa
  "/access/profile",
  // end mfa
  "/settings",
  "/settings/setup",
  "/settings/general",
  "/settings/event-types",
  "/settings/volcanoes",
  "/settings/volcanoes?section=hazards",
  "/settings/volcanoes?section=velocity",
  "/settings/volcanoes?section=detection",
  "/settings/volcanoes?section=picks",
  "/settings/volcanoes?section=magnitude",
  "/settings/volcanoes?section=repeating",
  "/settings/volcanoes?section=moment",
  "/settings/volcanoes?section=spectra",
  "/settings/volcanoes?section=tremor",
  "/settings/volcanoes?section=noise",
  "/settings/volcanoes?section=alerts",
  "/settings/alert-routing",
  "/settings/alert-routing?tab=channels",
  "/settings/alert-routing?tab=messages",
  "/hello-world",
  "/hello-world/about",
  "/stream-health",
  "/stream-health/rules",
  "/stream-health/qc-tuning",
  "/stream-health/qc-tuning?tab=soh",
  "/stream-health/qc-tuning?tab=noise",
  "/stream-health?sid=FDSN:XX_ST01_00_H_H_Z",
  "/gateways",
  "/gateways/gw-dev-b",
  "/gateways/gw-dev-b?tab=streams",
  "/gateways/gw-dev-b?tab=conditions",
  "/gateways/gw-dev-b?tab=counters",
  "/gateways/gw-dev-b?tab=mapping",
  "/gateways/gw-dev-b?tab=raw",
  "/rsam",
  "/live?sid=FDSN:XX_ST01_00_H_H_Z&sid=FDSN:XX_ST02_00_H_H_Z&window=1",
  "/picker/events",
  // The picker and an event's detail draw on canvas (zrender), which jsdom does not provide; the browser walkthrough
  // checks them (.state/shots).
  "/picker/seismicity",
  "/picker/events?suggestion=differs",
  "/picker/classifier",
  "/picker/alerts",
  "/picker/hypocentres",
  "/picker/hypocentres?origin=absolute",
  "/picker/hypocentres?relocate=1",
  "/help",
  "/help?from=picker",
  "/help?q=rockfall",
  "/help/guides",
  "/help/guides/pick-an-event",
  "/help/events",
  "/help/events/VTA",
  "/help/runbooks",
  "/help/shortcuts",
  "/help/glossary",
  "/assessment",
  "/assessment/reports",
  "/assessment/new",
  "/assessment/reports/11111111-1111-4111-8111-111111111111",
  "/assessment/reports/44444444-4444-4444-8444-444444444444",
  "/assessment/reports/11111111-1111-4111-8111-111111111111/print",
  "/updates",
  "/updates/releases",
  "/updates/rollouts/ro-1",
  "/updates/rollouts/ro-0",
  "/updates/programs",
  "/updates/programs/so2-sensor",
  "/updates/programs/camera-sync",
  "/acquisition",
  "/acquisition/all",
  "/acquisition/acq-st01-tilt",
  "/acquisition/acq-bravo-weather",
  "/acquisition/acq-st01-seismic",
  "/acquisition/acq-st04-battery",
  "/assets/ast-pc-ops",
  "/logs",
  "/logs?by=service&range=24h&service=fleet",
  "/logs?q=nothing-matches-this",
  "/logs?station=ST01",
  "/logs?mode=patterns&level=warn",
  "/logs?not_station=ST01&start=2026-11-29T10:00:00Z&end=2026-11-29T11:00:00Z",
  "/stations/ST01?tab=logs",
  "/stations/ST04?tab=logs",
  "/stations/ST01?tab=remote",
  "/stations/ST04?tab=remote",
  "/stations/ST01?tab=access",
  "/picker/catalogues",
  "/picker/catalogues/main",
  "/picker/catalogues/interns-2026",
  "/picker/catalogues/interns-2026/compare",
  "/picker/catalogues/nowhere",
  "/picker/events?catalogue=interns-2026",
  "/picker/seismicity?catalogue=interns-2026",
  "/picker/classifier?catalogue=interns-2026",
  "/picker/hypocentres?catalogue=interns-2026",
  // external catalogue exchange
  "/picker/catalogues/regional",
  "/picker/catalogues/regional/import",
  "/picker/catalogues/regional/match",
  "/picker/catalogues/interns-2026/match",
  "/picker/catalogues/interns-2026/import",
  // end external catalogue exchange
  // broadcast
  "/broadcast",
  "/broadcast/broadcasts",
  "/broadcast/broadcasts/bc-level3",
  "/broadcast/broadcasts/bc-ash-update",
  "/broadcast/broadcasts/bc-drill-sat",
  "/broadcast/compose",
  "/broadcast/compose/bc-monthly",
  "/broadcast/replies",
  "/broadcast/contacts",
  "/broadcast/contacts?quality=missing_consent",
  "/broadcast/contacts/c-1001",
  "/broadcast/contacts/import",
  "/broadcast/contacts/duplicates",
  "/broadcast/organisations",
  "/broadcast/organisations/org-village1",
  "/broadcast/groups",
  "/broadcast/groups/g-krb3",
  "/broadcast/groups/g-village-heads",
  "/broadcast/templates",
  "/broadcast/templates/tpl-level",
  "/broadcast/templates/new",
  "/broadcast/channels",
  "/broadcast/settings",
  "/broadcast/settings?tab=blocked",
  // planner
  "/planner",
  "/planner/tasks",
  "/planner/tasks?group=status",
  "/planner/tasks/board",
  "/planner/tasks/calendar",
  "/planner/tasks/timeline",
  "/planner/tasks/task-radio-st05",
  "/planner/tasks/no-such-task",
  "/planner/plans",
  "/planner/plans/plan-gnss-summit",
  "/planner/plans/plan-gnss-summit?tab=tasks",
  "/planner/plans/plan-gnss-summit?tab=risks",
  "/planner/plans/plan-gnss-summit?tab=equipment",
  "/planner/plans/plan-gnss-summit?tab=history",
  "/planner/plans/plan-gnss-summit?tab=docs",
  "/planner/plans/plan-gnss-summit?tab=activity",
  "/planner/plans/plan-edm-south",
  "/planner/maintenance",
  "/planner/maintenance/ms-st03-power",
  "/planner/team",
  "/planner/reports",
  "/planner/inbox",
  "/planner/activity",
  "/planner/plans/roadmap",
  "/planner/templates",
  // end planner
  // deformation
  "/deformation",
  "/deformation/gnss",
  "/deformation/network",
  "/deformation/gnss?stations=ST01,ST03&remove=trend",
  "/deformation/gnss?stations=ST01&ref=IGS20&range=3y",
  "/deformation/baselines",
  "/deformation/tilt",
  "/deformation/tilt?axes=xy",
  "/deformation/surveys",
  "/deformation/baselines?pair=ST01-ST02&range=1y",
  "/deformation/model",
  "/deformation/events?range=3y",
  // end deformation
  // twin
  "/twin",
  "/twin?view=graph&node=ST04",
  "/twin/stations",
  "/twin/stations/ST01",
  "/twin/stations/ST01?tab=history",
  "/twin/stations/ST01?tab=maintenance",
  "/twin/impact",
  "/twin/impact?fail=gw:gw-dev-a",
  "/twin/forecasts",
  "/twin/changes",
  // end twin
  // twin volcano
  "/twin/volcano/volcano1",
  "/twin/volcano/volcano1?view=section",
  "/twin/volcano/volcano1?view=plan",
  "/twin/volcano/volcano1/models",
  // end twin volcano
  // lahar
  "/lahar",
  "/lahar/rain",
  "/lahar/rain?total=r24h",
  "/lahar/flow",
  "/lahar/flow?river=beta",
  "/lahar/flow/events/fe-gamma-now",
  "/lahar/flow/events/fe-beta-week",
  "/lahar/alarms",
  "/lahar/events",
  "/lahar/events?season=all",
  "/lahar/settings",
  "/lahar/settings?tab=points&river=gamma",
  "/lahar/settings?tab=gauges",
  "/lahar/settings?tab=detectors&river=gamma",
  "/lahar/settings?tab=thresholds&river=gamma",
  "/lahar/settings?tab=warnings&river=gamma",
  // end lahar
  // gas
  "/gas",
  "/gas/doas",
  "/gas/doas?instrument=doas-west&scan=sc-doas-west-1795161600",
  "/gas/doas?tab=traverses",
  "/gas/multigas",
  "/gas/campaigns",
  "/gas/campaigns/cp-sample-earlier",
  "/gas/campaigns/cp-sample-recent",
  "/gas/trends",
  "/gas/import",
  "/gas/settings",
  "/gas/settings?tab=fumaroles",
  "/gas/settings?tab=thresholds",
  // end gas
  // infrasound
  "/infrasound",
  "/infrasound?volcano=vol1&array=IS-A",
  "/infrasound/settings",
  "/infrasound/settings?tab=processing",
  "/cameras/dome",
  `/cameras/dome?sid=${encodeURIComponent("FDSN:XX_ST01_CT_Y_I_T")}`,
  // end infrasound
  // thermal
  "/thermal",
  `/thermal/cameras/${encodeURIComponent(THERMAL_SID)}`,
  `/thermal/cameras/${encodeURIComponent(THERMAL_SID)}?hours=168`,
  "/thermal/hotspots",
  "/thermal/hotspots?days=365",
  "/thermal/import",
  "/thermal/settings",
  "/deformation/insar",
  "/deformation/insar?tool=profile&a=100.38570,-7.54070&b=100.50570,-7.54070&station=ST01",
  // end thermal
  // similarity
  "/similarity",
  `/similarity/families/${SIM_IDS.families[0]}`,
  "/similarity/matching",
  `/similarity/runs/${SIM_IDS.run}`,
  // end similarity
  // forecast
  "/forecast",
  "/forecast/rules",
  "/forecast/ffm",
  `/forecast/ffm?fit=${FC_FIT}`,
  "/forecast/dvv",
  "/forecast/dvv?volcano=othervolcano",
  // end forecast
  // asl
  "/rsam/sources",
  "/rsam/sources?range=24h&edge=1",
  "/rsam/sources/calibration",
  "/rsam/sources/calibration?cal=cal-1",
  // end asl
  // aviation
  "/aviation",
  "/aviation/compose",
  "/aviation/compose/vona-tiwtiuy6bj",
  "/aviation/notices",
  "/aviation/notices/vona-pending",
  "/aviation/notices/vona-s16",
  "/aviation/notices/vona-s16/print",
  "/aviation/observations",
  "/aviation/settings",
  "/aviation/settings?tab=delivery",
  "/aviation/settings?tab=recipients",
  // end aviation
  // eruption
  "/eruption",
  "/eruption?wall=1",
  // end eruption
  // obslog
  "/obslog",
  "/obslog/log",
  "/obslog/log/new",
  "/obslog/log/entries/obs-c4kwqpwv9w",
  "/obslog/shifts/sh-post-wh79kx3me6-20261205-1200",
  "/obslog/reports",
  "/obslog/reports/rpt-amxgdb6nnd",
  "/obslog/reports/rpt-ketbku5hsb",
  "/obslog/reports/rpt-amxgdb6nnd/print",
  "/obslog/reports/rpt-templated-draft",
  "/obslog/reports/rpt-templated-signed",
  "/obslog/reports/rpt-templated-signed/print",
  "/obslog/settings",
  "/obslog/settings/template",
  // end obslog
  "/correlate",
  "/correlate/new",
  // alarms
  "/alarms",
  "/alarms/a/al-vaultsample",
  "/alarms/rota",
  "/alarms/analytics",
  "/alarms/drills",
  "/alarms/settings",
  // end alarms
  "/notebooks",
  // cameras
  "/cameras",
  "/cameras?layout=1%2B5",
  "/cameras?layout=3x3&focus=1",
  "/cameras?layout=2x2&wall=1",
  "/cameras/live",
  "/cameras/live?cam=FDSN:XX_ST01_CM_Y_I_V",
  "/cameras/live?cam=feed:st01-crater&at=2026-12-05T03:00:00.000Z&src=FDSN:XX_ST01_CM_Y_I_V",
  "/cameras/gallery",
  "/cameras/gallery?kind=still&cam=FDSN:XX_ST01_CM_Y_I_V",
  "/cameras/gallery?at=2026-12-05T03:00:00.000Z&from=2026-12-05T02:30:00.000Z&to=2026-12-05T03:30:00.000Z",
  "/cameras/storage",
  "/cameras/health",
  "/cameras/recordings",
  "/cameras/retention",
  "/cameras/retention?tab=triggers",
  "/cameras/retention?tab=actions",
  "/cameras/camera/FDSN%3AXX_ST01_CM_Y_I_V",
  // end cameras
  // developer
  "/developer",
  "/developer?q=catalogue",
  "/developer/guides",
  "/developer/guides/console/overview",
  "/developer/guides/getting-started/running",
  "/developer/guides/architecture/auth",
  "/developer/api",
  "/developer/api?q=%2Fv1%2Fevents",
  "/developer/api/planner",
  "/developer/api/planner?op=listTasks",
  "/developer/api/planner?op=createTask",
  "/developer/api/platform?op=getDesiredState",
  "/developer/authorization",
  "/developer/authorization?tab=permissions&q=planner",
  "/developer/authorization?tab=names",
  "/developer/sdks",
  "/developer/sdks/edge",
  "/developer/guides/no-such-guide",
  // end developer
];

/**
 * Every page in one language. Each language is a test file of its own (a11y.en, a11y.id): one process holding both runs
 * out of memory on a small machine.
 */
export const accessibility = (locale: "en" | "id") => describe(`accessibility (${locale})`, () => {
  beforeAll(() => {
    setToken("test-token");
    setLocale(locale);
    vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => respond(typeof input === "string" ? input : input instanceof URL ? input.pathname + input.search : input.url, init)));
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterAll(() => {
    setLocale("en");
    sessionStorage.clear();
    localStorage.clear();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each(DOCK_PANELS)("/picker?dock=%s: the side panel open beside the charts has no axe violations", async (id) => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, refetchInterval: false } } });
    const at = Date.now() - 3600_000;
    const { container } = render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={[`/picker?dock=${id}`]}>
          <main>
            <h1>Picker</h1>
            <Dock
              open={id}
              onToggle={() => {}}
              onClose={() => {}}
              width={360}
              onWidth={() => {}}
              workspace={{ current: null }}
              ctx={{
                volcano: { id: "volcano1", display_name: "Volcano 1", timezone: "Asia/Jakarta" } as never,
                catalogue: "main",
                timeZone: "Asia/Jakarta",
                types: [],
                focus: { start: at, end: at + 300_000, at, event: false },
                follow: true,
                openEventId: null,
                stations: ["ST01"],
                tracks: [{ id: "t1", sid: "FDSN:XX_ST01_00_H_H_Z", label: "ST01 HHZ" }, { id: "t2", sid: "FDSN:XX_ST01_00_H_H_N", label: "ST01 HHN" }, { id: "t3", sid: "FDSN:XX_ST01_00_H_H_E", label: "ST01 HHE" }],
                client: new WaveClient({ token: () => null, inline: true }),
                jumpTo: () => {},
                openEvent: () => {},
                settings: DEFAULT_SETTINGS,
                setSettings: () => {},
                window: { start: at + 60_000, end: at + 90_000 },
                picks: [{ id: "p1", trackId: "t1", sid: "FDSN:XX_ST01_00_H_H_Z", phase: "P", time: at + 62_000, polarity: "up" }],
                event: null,
                readOnly: false,
                editPicks: () => {},
                placePick: () => {},
                onEventChanged: () => {},
                openEventById: () => {},
                available: ["FDSN:XX_ST01_00_H_H_Z", "FDSN:XX_ST01_00_H_H_N", "FDSN:XX_ST01_00_H_H_E"],
              }}
            />
          </main>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const region = await screen.findByRole("region");
    await waitFor(() => expect(region.querySelector('[aria-busy="true"], [data-loading="true"]')).toBeNull(), { timeout: 30_000 });
    await new Promise((r) => setTimeout(r, 300));
    const results = await axe.run(container, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] },
      rules: { "color-contrast": { enabled: false }, region: { enabled: false } },
    });
    const violations = results.violations.map((v) => `${v.id}: ${v.help} → ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(" | ")}`);
    cleanup();
    qc.clear();
    expect(violations).toEqual([]);
  });

  it.each(DOCK_PANELS)("/picker?dock=%s with no event open shows the empty state without axe violations", async (id) => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false, refetchInterval: false } } });
    const { container } = render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={[`/picker?dock=${id}`]}>
          <main>
            <h1>Picker</h1>
            <Dock open={id} onToggle={() => {}} onClose={() => {}} width={360} onWidth={() => {}} workspace={{ current: null }} ctx={{ client: new WaveClient({ token: () => null, inline: true }), settings: DEFAULT_SETTINGS }} />
          </main>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const region = await screen.findByRole("region");
    await waitFor(() => expect(region.querySelector('[aria-busy="true"], [data-loading="true"]')).toBeNull(), { timeout: 30_000 });
    const results = await axe.run(container, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] },
      rules: { "color-contrast": { enabled: false }, region: { enabled: false } },
    });
    const violations = results.violations.map((v) => `${v.id}: ${v.help} → ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(" | ")}`);
    cleanup();
    qc.clear();
    expect(violations).toEqual([]);
  });

  it("/assistant/c/cv-views with an answer holding charts, a table, an event list and a map has no axe violations", async () => {
    const r = await check("/assistant/c/cv-views", async () => {
      await screen.findByRole("table", { name: "Events by type" }, { timeout: 30_000 });
      await screen.findByRole("img", { name: "RSAM ST01 and event rate" });
      await screen.findByRole("list", { name: "Largest events" });
      await screen.findByRole("img", { name: /^(Stations|Stasiun): ST01$/ });
      fireEvent.click(screen.getByRole("button", { name: /^(Show RSAM ST01 and event rate as a table|Tampilkan RSAM ST01 and event rate sebagai tabel)$/ }));
      await screen.findByRole("table", { name: "RSAM ST01 and event rate" });
    });
    expect(r.crashed).toBeNull();
    expect(r.violations).toEqual([]);
  }, 120_000);

  it("/rsam with the assistant drawer open has no axe violations", async () => {
    const r = await check("/rsam", async () => {
      fireEvent.keyDown(window, { key: "i", ctrlKey: true });
      const panel = await screen.findByRole("complementary", { name: /^(Assistant|Asisten)$/ });
      await within(panel).findByRole("textbox", { name: /^(Question|Pertanyaan)$/ });
    });
    expect(r.crashed).toBeNull();
    expect(r.violations).toEqual([]);
  }, 120_000);

  it("/access/remote with a certificate issued has no axe violations", async () => {
    const r = await check("/access/remote", async () => {
      fireEvent.change(await screen.findByRole("textbox", { name: /^(Public key|Kunci publik)/ }), { target: { value: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIEVoQh+I1EjDzNK40DdQOXbEMzghbY5POwbOMUNq0DpS ops@laptop" } });
      fireEvent.change(screen.getByRole("textbox", { name: /^(Reason|Alasan)/ }), { target: { value: "Replace the failed disk on core-2" } });
      fireEvent.click(screen.getByRole("button", { name: /^(Request certificate|Minta sertifikat)$/ }));
      await screen.findByText(/known_hosts/);
      await screen.findByRole("button", { name: /id_ed25519-cert\.pub/ });
    });
    expect(r.crashed).toBeNull();
    expect(r.violations).toEqual([]);
  }, 120_000);

  it("/access/remote with a key error has no axe violations", async () => {
    const r = await check("/access/remote", async () => {
      fireEvent.change(await screen.findByRole("textbox", { name: /^(Public key|Kunci publik)/ }), { target: { value: "ssh-rsa AAAAB3NzaC1yc2E me" } });
      fireEvent.click(screen.getByRole("button", { name: /^(Request certificate|Minta sertifikat)$/ }));
      await screen.findByText(/Ed25519 keys are accepted|kunci Ed25519 yang diterima/);
    });
    expect(r.crashed).toBeNull();
    expect(r.violations).toEqual([]);
  }, 120_000);

  it("/access/remote with the revoke confirmation open has no axe violations", async () => {
    const r = await check("/access/remote?tab=grants", async () => {
      fireEvent.click((await screen.findAllByRole("button", { name: /^(Revoke the grant for|Cabut akses untuk) admin@/ }))[0]!);
      await screen.findByRole("alertdialog");
    });
    expect(r.crashed).toBeNull();
    expect(r.violations).toEqual([]);
  }, 120_000);

  it("/network/sites/site-st01?tab=access with a row's grants open has no axe violations", async () => {
    const r = await check("/network/sites/site-st01?tab=access", async () => {
      fireEvent.click(await screen.findByRole("button", { name: /^(Details for|Rincian untuk) ana@/ }));
      await screen.findByRole("combobox", { name: /^(Role for|Peran untuk) ana@/ });
    });
    expect(r.crashed).toBeNull();
    expect(r.violations).toEqual([]);
  }, 120_000);

  it("/stations/ST01?tab=access as a matrix, filtered to a role, has no axe violations", async () => {
    const r = await check("/stations/ST01?tab=access", async () => {
      fireEvent.click(await screen.findByRole("button", { name: /^(Viewer|Pembaca): \d/ }));
      fireEvent.click(screen.getByRole("radio", { name: /^(Matrix|Matriks)/ }));
      await screen.findByRole("region", { name: /^(Roles by who holds them|Peran menurut pemegangnya)$/ });
    });
    expect(r.crashed).toBeNull();
    expect(r.violations).toEqual([]);
  }, 120_000);

  it("/live with the channel drawer open has no axe violations", async () => {
    const r = await check("/live?ch=XX.ST01.00.HHZ,XX.ST02.00.HHZ", async () => {
      fireEvent.click(await screen.findByRole("button", { name: /Add channels|Tambah kanal/ }));
      await screen.findByRole("dialog");
      // Open a station in the tree so channel rows are checked too.
      const tree = await screen.findByRole("tree");
      fireEvent.keyDown(tree, { key: "ArrowRight" });
      await waitFor(() => expect(document.querySelector('[role="treeitem"][aria-level="2"]')).not.toBeNull());
    });
    expect(r.crashed).toBeNull();
    expect(r.violations).toEqual([]);
  }, 120_000);

  // workbench
  it("/live with the analysis workbench open on a channel has no axe violations", async () => {
    const r = await check("/live?ch=XX.ST01.00.HHZ", async () => {
      fireEvent.click(await screen.findByRole("button", { name: /Analyse FDSN:XX_ST01_00_H_H_Z|Analisis FDSN:XX_ST01_00_H_H_Z/ }));
      const dialog = await screen.findByRole("dialog");
      await waitFor(() => expect(within(dialog).getByRole("img", { name: /Amplitude spectrum of|Spektrum amplitudo/ })).toBeTruthy(), { timeout: 30_000 });
      await waitFor(() => expect(dialog.querySelector('[aria-busy="true"]')).toBeNull(), { timeout: 30_000 });
    });
    expect(r.crashed).toBeNull();
    expect(r.violations).toEqual([]);
  }, 120_000);
  // end workbench

  it("/updates with a station's detail and the start form open has no axe violations", async () => {
    const r = await check("/updates", async () => {
      fireEvent.click(await screen.findByRole("button", { name: /^ST03:/ }));
      await screen.findByRole("dialog");
    });
    expect(r.crashed).toBeNull();
    expect(r.violations).toEqual([]);
  }, 120_000);

  it("/updates with the abort confirmation open has no axe violations", async () => {
    const r = await check("/updates", async () => {
      fireEvent.click(await screen.findByRole("button", { name: /^(Abort|Batalkan)$/ }));
      await screen.findByRole("alertdialog");
    });
    expect(r.crashed).toBeNull();
    expect(r.violations).toEqual([]);
  }, 120_000);

  it("/updates with the start form open has no axe violations", async () => {
    fleetIdle = true;
    try {
      const r = await check("/updates", async () => {
        fireEvent.click(await screen.findByRole("button", { name: /Start rollout|Mulai peluncuran/ }));
        await screen.findByRole("checkbox", { name: "ST01" });
      });
      expect(r.crashed).toBeNull();
      expect(r.violations).toEqual([]);
    } finally {
      fleetIdle = false;
    }
  }, 120_000);

  it("/updates/rollouts/ro-0 with a station's program state open has no axe violations", async () => {
    const r = await check("/updates/rollouts/ro-0", async () => {
      fireEvent.click(await screen.findByRole("button", { name: /^ST01:/ }));
      await screen.findByRole("region", { name: /so2-sensor/ });
    });
    expect(r.crashed).toBeNull();
    expect(r.violations).toEqual([]);
  }, 120_000);

  it("/updates/programs/so2-sensor with the assign form open has no axe violations", async () => {
    const r = await check("/updates/programs/so2-sensor", async () => {
      fireEvent.click(await screen.findByRole("button", { name: /Assign to station|Tetapkan ke stasiun/ }));
      await screen.findByRole("dialog");
      fireEvent.change(screen.getByRole("combobox", { name: /^(Station|Stasiun)/ }), { target: { value: "ST02" } });
      fireEvent.change(screen.getByRole("textbox", { name: /^(Key|Kunci) 1$/ }), { target: { value: "bad-key" } });
      await screen.findByText(/^(Use upper-case|Gunakan hanya huruf kapital)/);
    });
    expect(r.crashed).toBeNull();
    expect(r.violations).toEqual([]);
  }, 120_000);

  it("/updates/programs/so2-sensor with a station's change form open has no axe violations", async () => {
    const r = await check("/updates/programs/so2-sensor", async () => {
      fireEvent.click(await screen.findByRole("button", { name: /^(Change|Ubah) .*ST04$/ }));
      await screen.findByRole("dialog");
      fireEvent.change(screen.getByRole("textbox", { name: /^(Key|Kunci) 1$/ }), { target: { value: "SERIAL_PORT" } });
      await screen.findByText(/KALDERA_CONFIG_SERIAL_PORT/);
    });
    expect(r.crashed).toBeNull();
    expect(r.violations).toEqual([]);
  }, 120_000);

  it("/updates with the start form open for a program has no axe violations", async () => {
    fleetIdle = true;
    try {
      const r = await check("/updates", async () => {
        fireEvent.click(await screen.findByRole("button", { name: /Start rollout|Mulai peluncuran/ }));
        const subject = await screen.findByRole("combobox", { name: /What to update|Yang diperbarui/ });
        await screen.findByRole("option", { name: /so2-sensor/ });
        fireEvent.change(subject, { target: { value: "so2-sensor" } });
        await screen.findByRole("checkbox", { name: "ST04" });
      });
      expect(r.crashed).toBeNull();
      expect(r.violations).toEqual([]);
    } finally {
      fleetIdle = false;
    }
  }, 120_000);

  it("/logs with a line open, its surrounding lines and the patterns has no axe violations", async () => {
    const r = await check("/logs", async () => {
      const row = await screen.findByRole("row", { name: /rollout halted/ });
      fireEvent.click(row);
      const pane = await screen.findByRole("dialog", { name: /^(Line|Baris)$/ });
      await within(pane).findByText("health check failed after restart");
      within(pane).getByRole("button", { name: /^(Show only request_id req-7f3a|Tampilkan hanya request_id req-7f3a)$/ });
      fireEvent.click(within(pane).getByRole("button", { name: /^(Show surrounding lines|Tampilkan baris sekitar)$/ }));
      await within(pane).findByRole("list", { name: /^(Surrounding lines|Baris sekitar)$/ });
      expect(row.getAttribute("aria-selected")).toBe("true");
    });
    expect(r.crashed).toBeNull();
    expect(r.violations).toEqual([]);
  }, 120_000);

  it("/logs?mode=patterns groups the lines by pattern", async () => {
    const r = await check("/logs?mode=patterns", async () => {
      await screen.findByRole("table", { name: /(grouped by message pattern|dikelompokkan menurut pola pesan)/ });
      await screen.findByRole("button", { name: "rollout halted" });
      screen.getByRole("button", { name: /^(Show the lines with rollout halted|Tampilkan baris dengan rollout halted)$/ });
    });
    expect(r.crashed).toBeNull();
    expect(r.violations).toEqual([]);
  }, 120_000);

  it("/logs with the filter panel open has no axe violations", async () => {
    const r = await check("/logs?not_service=iam&follow=1", async () => {
      fireEvent.click(await screen.findByRole("button", { name: /^(Show the filter panel|Tampilkan panel filter)$/ }));
      const panel = await screen.findByRole("dialog", { name: /^(Filter by field|Filter per kolom)$/ });
      await within(panel).findByRole("button", { name: /^ST01/ });
      within(panel).getByText(/^(\(left out\)|\(dikecualikan\))$/);
    });
    expect(r.crashed).toBeNull();
    expect(r.violations).toEqual([]);
  }, 120_000);

  it("/stations/ST01?tab=logs shows only that station's lines and the full-logs countdown", async () => {
    const r = await check("/stations/ST01?tab=logs", async () => {
      await screen.findByRole("row", { name: /no reply from the inclinometer/ });
      await screen.findByRole("timer", { name: /(Full logs at info|Log lengkap tingkat info)/ });
      await screen.findByRole("button", { name: /^(Stop|Hentikan)$/ });
      expect(screen.queryByRole("row", { name: /rollout halted/ })).toBeNull();
    });
    expect(r.crashed).toBeNull();
    expect(r.violations).toEqual([]);
  }, 120_000);

  it("/stations/ST04?tab=logs with the full-logs request open has no axe violations", async () => {
    const r = await check("/stations/ST04?tab=logs", async () => {
      fireEvent.click(await screen.findByRole("button", { name: /^(Request full logs|Minta log lengkap)$/ }));
      await screen.findByRole("alertdialog");
      await screen.findByRole("combobox", { name: /^(Level|Tingkat)$/ });
      fireEvent.change(screen.getByRole("combobox", { name: /^(For|Selama)$/ }), { target: { value: "1h" } });
    });
    expect(r.crashed).toBeNull();
    expect(r.violations).toEqual([]);
  }, 120_000);

  it("/stations/ST01?tab=remote shows the live session and the End now confirmation", async () => {
    const r = await check("/stations/ST01?tab=remote", async () => {
      await screen.findByRole("timer", { name: /(Remote access ends in|Akses jarak jauh berakhir dalam)/ });
      await screen.findByText(/^(Connected until|Terhubung sampai)/);
      fireEvent.click(screen.getByRole("button", { name: /^(End now|Akhiri sekarang)$/ }));
      await screen.findByRole("alertdialog");
    });
    expect(r.crashed).toBeNull();
    expect(r.violations).toEqual([]);
  }, 120_000);

  it("/stations/ST04?tab=remote with a session opened shows the certificate and the ssh command", async () => {
    const r = await check("/stations/ST04?tab=remote", async () => {
      fireEvent.change(await screen.findByRole("textbox", { name: /^(Public key|Kunci publik)/ }), { target: { value: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIEVoQh+I1EjDzNK40DdQOXbEMzghbY5POwbOMUNq0DpS ops@laptop" } });
      fireEvent.change(screen.getByRole("textbox", { name: /^(Reason|Alasan)/ }), { target: { value: "Check the battery monitor" } });
      fireEvent.click(screen.getByRole("button", { name: /^(Open remote access|Buka akses jarak jauh)$/ }));
      await screen.findByText(/kalstation@station-st04$/);
      await screen.findByRole("button", { name: /id_ed25519-cert\.pub/ });
      await screen.findByText(/^(Waiting for the station|Menunggu stasiun)$/);
    });
    expect(r.crashed).toBeNull();
    expect(r.violations).toEqual([]);
  }, 120_000);

  it("/logs?station=ST01 filters to the station in the filter bar", async () => {
    const r = await check("/logs?station=ST01", async () => {
      await screen.findByRole("row", { name: /upload failed; will retry/ });
      await screen.findByText("ST01", { selector: "summary span" });
      expect(screen.queryByRole("row", { name: /rollout halted/ })).toBeNull();
    });
    expect(r.crashed).toBeNull();
    expect(r.violations).toEqual([]);
  }, 120_000);

  it("/logs when the log store is down shows that logs are unavailable", async () => {
    logsDown = true;
    try {
      const r = await check("/logs", async () => {
        await screen.findByText(/^(Logs are unavailable|Log tidak tersedia)/);
        await screen.findByRole("button", { name: /^(Retry|Coba lagi)$/ });
      });
      expect(r.crashed).toBeNull();
      expect(r.violations).toEqual([]);
      expect(r.h1s).toBe(1);
    } finally {
      logsDown = false;
    }
  }, 120_000);

  it("/acquisition with the register form open has no axe violations", async () => {
    const r = await check("/acquisition", async () => {
      fireEvent.click(await screen.findByRole("button", { name: /Register acquisition|Daftarkan akuisisi/ }));
      await screen.findByRole("dialog");
    });
    expect(r.crashed).toBeNull();
    expect(r.violations).toEqual([]);
  }, 120_000);

  it("/acquisition/acq-bravo-weather with the edit form open has no axe violations", async () => {
    const r = await check("/acquisition/acq-bravo-weather", async () => {
      fireEvent.click(await screen.findByRole("button", { name: /^(Edit|Ubah)$/ }));
      await screen.findByRole("dialog");
    });
    expect(r.crashed).toBeNull();
    expect(r.violations).toEqual([]);
  }, 120_000);

  it("/rsam with spectral streams draws the spectral page with its summary and explanation", async () => {
    spectralStreams = true;
    try {
      const r = await check("/rsam?station=ST01&range=7d", async () => {
        await screen.findByText(/^(Frequency Index is|Frequency Index -?\d)/);
        await screen.findByRole("slider", { name: /Spectrogram cursor|Kursor spektrogram/ });
        fireEvent.click(screen.getByRole("button", { name: /^(How to read|Cara membaca)$/ }));
        fireEvent.click(screen.getAllByRole("button", { name: /^(1 h|1 jam)$/ })[0]!);
      });
      expect(r.crashed).toBeNull();
      expect(r.violations).toEqual([]);
      expect(r.h1s).toBe(1);
    } finally {
      spectralStreams = false;
    }
  }, 120_000);

  it("/rsam for a station without spectral streams says the spectral application is not running", async () => {
    spectralStreams = true;
    try {
      const r = await check("/rsam?station=ST02", async () => {
        await screen.findByText(/^(The spectral application is not running|Aplikasi spektral tidak berjalan)/);
      });
      expect(r.crashed).toBeNull();
      expect(r.violations).toEqual([]);
    } finally {
      spectralStreams = false;
    }
  }, 120_000);

  it("/picker/seismicity draws the size statistics with the b-value and the strain release", async () => {
    const r = await check("/picker/seismicity?view=size", async () => {
      await screen.findByText(/^b = 1[.,]02 ± 0[.,]08 (above|di atas) Mc 1[.,]3/);
      await screen.findByRole("img", { name: /^(Frequency–magnitude distribution|Distribusi frekuensi–magnitudo)/ });
      await screen.findByRole("img", { name: /^(b-value over time|Nilai b terhadap waktu)/ });
      fireEvent.click(screen.getByRole("radio", { name: /^(200 events|200 peristiwa)$/ }));
      fireEvent.click(screen.getByRole("radio", { name: /^Linear$/ }));
    });
    expect(r.crashed).toBeNull();
    expect(r.violations).toEqual([]);
  }, 120_000);

  it("/picker/classifier draws the agreement matrix and links disagreements to events", async () => {
    const r = await check("/picker/classifier", async () => {
      await screen.findByRole("table", { name: /^(Confusion matrix of 30 reviewed events|Matriks kebingungan dari 30 peristiwa)/ });
      expect((await screen.findAllByRole("link", { name: /^(Open|Buka)/ })).length).toBeGreaterThan(0);
    });
    expect(r.crashed).toBeNull();
    expect(r.violations).toEqual([]);
  }, 120_000);

  it("/picker/hypocentres in compare mode draws absolute and relocated origins with their shifts and the velocity model", async () => {
    const r = await check("/picker/hypocentres?origin=compare", async () => {
      await screen.findByRole("list", { name: /^(Legend|Keterangan)$/ });
      fireEvent.click(await screen.findByRole("button", { name: /^(Absolute and relocated|Absolut dan relokasi)$/ }));
      await screen.findByRole("table", { name: /^(Absolute and relocated|Absolut dan relokasi)$/ });
      await screen.findByRole("img", { name: /^(Velocity–depth profile of andesitic-generic|Profil kecepatan–kedalaman andesitic-generic), 4/ });
      await screen.findByText(/^(Uncalibrated|Belum dikalibrasi)$/);
      expect(screen.getByRole("radio", { name: /^(Compare|Bandingkan)$/ }).getAttribute("aria-checked")).toBe("true");
      await screen.findByText(/^8 (of|dari) 12$/);
    });
    expect(r.crashed).toBeNull();
    expect(r.violations).toEqual([]);
    expect(r.h1s).toBe(1);
  }, 120_000);

  it("/picker/hypocentres?origin=relocated before any relocation run explains that relocation is a batch", async () => {
    noRelocations = true;
    try {
      const r = await check("/picker/hypocentres?origin=relocated", async () => {
        await screen.findByText(/^(No relocated origins in this range|Tidak ada origin relokasi pada rentang ini)$/);
        expect(screen.queryByRole("img", { name: /^(Map of|Peta)/ })).toBeNull();
      });
      expect(r.crashed).toBeNull();
      expect(r.violations).toEqual([]);
    } finally {
      noRelocations = false;
    }
  }, 120_000);

  it(`/picker/events/${RELOCATED_EVENT} lists every origin with the preferred one marked`, async () => {
    const r = await check(`/picker/events/${RELOCATED_EVENT}`, async () => {
      const table = await screen.findByRole("table", { name: /^(Origin history|Riwayat origin) \(3 origins?\)$/ });
      expect(table.querySelectorAll("tbody tr")).toHaveLength(3);
      expect(table.textContent).toMatch(/(Preferred|Utama)/);
    });
    expect(r.crashed).toBeNull();
    expect(r.violations).toEqual([]);
    expect(r.h1s).toBe(1);
  }, 120_000);

  it("/access/groups/g-interns sets a member's end date", async () => {
    const r = await check("/access/groups/g-interns", async () => {
      const input = await screen.findByLabelText(/^(Membership of|Keanggotaan) admin@kaldera\.local/);
      fireEvent.change(input, { target: { value: "2027-01-31" } });
      expect((input as HTMLInputElement).value).toBe("2027-01-31");
      expect((await screen.findAllByText(/^(in|dalam) \d/, { selector: "span" })).length).toBe(2);
    });
    expect(r.crashed).toBeNull();
    expect(r.violations).toEqual([]);
  }, 120_000);

  it("/access/groups with the create form open has no axe violations", async () => {
    const r = await check("/access/groups", async () => {
      fireEvent.click(await screen.findByRole("button", { name: /^(New group|Grup baru)$/ }));
      const dialog = await screen.findByRole("dialog");
      fireEvent.change(within(dialog).getByRole("textbox", { name: /^(Name|Nama)$/ }), { target: { value: "Visiting researchers 2027" } });
      expect((within(dialog).getByRole("textbox", { name: /^(Identifier|Pengenal)/ }) as HTMLInputElement).value).toBe("visiting-researchers-2027");
    });
    expect(r.crashed).toBeNull();
    expect(r.violations).toEqual([]);
  }, 120_000);

  it("/access/check answers whether someone may do something", async () => {
    const r = await check("/access/check", async () => {
      fireEvent.change(await screen.findByRole("combobox", { name: /^(Permission|Izin)/ }), { target: { value: "registry.sites.readPreciseLocation" } });
      fireEvent.click(screen.getByRole("combobox", { name: /^(Type|Jenis)$/ }));
      fireEvent.click(screen.getByRole("option", { name: /^(Place|Tempat)$/ }));
      fireEvent.change(screen.getByRole("textbox", { name: /^(Place|Tempat)$/ }), { target: { value: "site-st01" } });
      fireEvent.click(screen.getByRole("button", { name: /^(Check|Periksa)$/ }));
      expect(await screen.findByRole("heading", { name: /^(Yes|Ya)$/ })).toBeTruthy();
      expect(screen.getByText("site:site-st01")).toBeTruthy();
    });
    expect(r.crashed).toBeNull();
    expect(r.violations).toEqual([]);
  }, 120_000);

  it("an app not granted shows the no-access page instead of the app", async () => {
    meApps = ["picker", "help"];
    try {
      const r = await check("/network", async () => {
        await screen.findByRole("heading", { level: 1, name: /^(You don't have access to this app|Anda tidak memiliki akses ke aplikasi ini)$/ });
        await screen.findByRole("link", { name: "desk@example.org" });
      });
      expect(r.crashed).toBeNull();
      expect(r.violations).toEqual([]);
      expect(r.h1s).toBe(1);
    } finally {
      meApps = null;
    }
  }, 120_000);

  it("switching the catalogue on the events page changes the catalogue button", async () => {
    const open = async () => fireEvent.click(await screen.findByRole("button", { name: /^(Catalogue|Katalog): / }));
    const r = await check("/picker/events", async () => {
      await screen.findByRole("button", { name: /^(Catalogue|Katalog): Main/ });
      await open();
      // jsdom has no layout, so the popover stays unplaced and hidden from the accessibility tree.
      const interns = (await screen.findAllByRole("radio", { hidden: true })).find((x) => x.textContent?.includes("Interns 2026"));
      fireEvent.click(interns!);
      await screen.findByRole("button", { name: /^(Catalogue|Katalog): Interns 2026/ });
      expect(localStorage.getItem("kal.picker.catalogue.admin@kaldera.local")).toBe("interns-2026");
      await open();
      fireEvent.click((await screen.findAllByRole("button", { hidden: true })).find((x) => /^(Back to main|Kembali ke main)$/.test(x.textContent ?? ""))!);
      await screen.findByRole("button", { name: /^(Catalogue|Katalog): Main/ });
    });
    expect(r.crashed).toBeNull();
    expect(r.violations).toEqual([]);
  }, 120_000);

  it.each([0, 1])("/picker/events/<event %i>, with its waveform, cameras and files, has no axe violations", async (i) => {
    // jsdom has no canvas; the seismogram needs one to draw on.
    const context: unknown = new Proxy(() => {}, { get: (_, k) => (k === Symbol.toPrimitive ? () => 0 : k === "width" ? 10 : context), set: () => true, apply: () => context });
    const canvas = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as never);
    try {
      const r = await check(`/picker/events/00000000-0000-4000-8000-00000000000${i}`, async () => {
        await screen.findByRole("button", { name: /rim-from-the-post/ });
        await screen.findAllByText(/ST01 · Crater camera, visible/);
      });
      expect(r.crashed).toBeNull();
      expect(r.violations).toEqual([]);
    } finally {
      canvas.mockRestore();
    }
  });

  it("/picker/events with events selected and the copy dialog open has no axe violations", async () => {
    const r = await check("/picker/events", async () => {
      fireEvent.click(await screen.findByRole("checkbox", { name: /^(Select every event on this page|Pilih semua peristiwa di halaman ini)$/ }));
      fireEvent.click(await screen.findByRole("button", { name: /^(Copy 3 events to catalogue|Salin 3 peristiwa ke katalog)/ }));
      const dialog = await screen.findByRole("dialog");
      await within(dialog).findByRole("option", { name: /Interns 2026/ });
    });
    expect(r.crashed).toBeNull();
    expect(r.violations).toEqual([]);
  }, 120_000);

  it(`/picker/events/${COPIED_EVENT} shows where the copy came from and offers to propose it`, async () => {
    const r = await check(`/picker/events/${COPIED_EVENT}`, async () => {
      await screen.findByText(/^(Copied from Main \(official\)|Disalin dari Main \(resmi\))$/);
      await screen.findByRole("link", { name: /^(Open the original|Buka aslinya)/ });
      fireEvent.click(await screen.findByRole("button", { name: /^(Propose to main|Usulkan ke main)$/ }));
      await screen.findByRole("alertdialog");
    });
    expect(r.crashed).toBeNull();
    expect(r.violations).toEqual([]);
    expect(r.h1s).toBe(1);
  }, 120_000);

  it("/picker/catalogues/interns-2026 edits members with a group picker and copies from main", async () => {
    const r = await check("/picker/catalogues/interns-2026", async () => {
      fireEvent.click(await screen.findByRole("button", { name: /^(Add member|Tambah anggota)$/ }));
      expect(screen.getAllByRole("combobox", { name: /^(Role|Peran)$/ })).toHaveLength(4);
      expect(screen.getAllByLabelText(/^(Until|Sampai) \(/)).toHaveLength(4);
      fireEvent.click(screen.getByRole("button", { name: /^(Copy from main|Salin dari main)/ }));
      await screen.findByRole("dialog");
    });
    expect(r.crashed).toBeNull();
    expect(r.violations).toEqual([]);
  }, 120_000);

  // external catalogue exchange
  it("/picker/catalogues/regional/import previews a plan with its counts, map, time axis and table", async () => {
    const r = await check("/picker/catalogues/regional/import", async () => {
      fireEvent.change(await screen.findByLabelText(/^(QuakeML file|Berkas QuakeML)$/), { target: { files: [new File(["<q/>"], "events.xml")] } });
      await screen.findByText(/^events\.xml/);
      fireEvent.change(await screen.findByRole("combobox", { name: /^(Event type|Jenis peristiwa)$/ }), { target: { value: "VTA" } });
      await waitFor(() => expect(screen.getByRole("button", { name: /^(Preview|Pratinjau)$/ }).hasAttribute("disabled")).toBe(false));
      fireEvent.click(screen.getByRole("button", { name: /^(Preview|Pratinjau)$/ }));
      await screen.findByRole("table", { name: /^(Incoming events|Peristiwa masuk)$/ });
      expect(screen.getAllByRole("img").length).toBeGreaterThan(1);
    });
    expect(r.crashed).toBeNull();
    expect(r.violations).toEqual([]);
  }, 120_000);
  // end external catalogue exchange

  it("/picker/catalogues/interns-2026/compare draws the counts, the type matrix and the pick differences", async () => {
    const r = await check("/picker/catalogues/interns-2026/compare", async () => {
      await screen.findByRole("table", { name: /^(Type confusion matrix of 2 matched events|Matriks kebingungan jenis dari 2 peristiwa cocok)$/ });
      await screen.findByRole("img", { name: /^(Distribution of P pick time differences|Sebaran selisih waktu pilihan P)/ });
      expect((await screen.findAllByRole("link", { name: /^(Open in|Buka di)/ })).length).toBeGreaterThan(2);
    });
    expect(r.crashed).toBeNull();
    expect(r.violations).toEqual([]);
    expect(r.h1s).toBe(1);
  }, 120_000);

  // mfa
  it("/sign-in at the second step has no axe violations", async () => {
    clearToken();
    try {
      const r = await check("/sign-in", async () => {
        fireEvent.change(screen.getByLabelText(/^Email$/), { target: { value: "admin@kaldera.local" } });
        fireEvent.change(screen.getByLabelText(/^(Password|Kata sandi)$/), { target: { value: "pw" } });
        fireEvent.click(screen.getByRole("button", { name: /^(Sign in|Masuk)$/ }));
        await screen.findByRole("heading", { name: /^(Confirm it is you|Pastikan ini Anda)$/ });
        fireEvent.click(screen.getByRole("button", { name: /^(Use a recovery code instead|Gunakan kode pemulihan)$/ }));
      });
      expect(r.violations).toEqual([]);
      expect(r.h1s).toBe(1);
    } finally {
      setToken("test-token");
    }
  }, 120_000);

  it("/access/profile with the authenticator app setup and the step-up dialog open has no axe violations", async () => {
    const r = await check("/access/profile", async () => {
      await screen.findByRole("table", { name: /^Passkey/ });
      fireEvent.click(screen.getByRole("button", { name: /^(Set up|Siapkan)$/ }));
      await screen.findByText("JBSW Y3DP EHPK 3PXP");
      void requestStepUp();
      const dialog = await screen.findByRole("dialog", { name: /^(Confirm it is you|Pastikan ini Anda)$/ });
      await within(dialog).findByRole("button", { name: /^(Verify|Verifikasi)$/ });
    });
    expect(r.crashed).toBeNull();
    expect(r.violations).toEqual([]);
  }, 120_000);

  it("/access/users/admin with the reset two-step sign-in confirmation open has no axe violations", async () => {
    const r = await check("/access/users/admin%40kaldera.local", async () => {
      fireEvent.click(await screen.findByRole("button", { name: /^(Reset two-step sign-in|Atur ulang masuk dua langkah)$/ }));
      await screen.findByRole("alertdialog");
    });
    expect(r.crashed).toBeNull();
    expect(r.violations).toEqual([]);
  }, 120_000);

  it("/sign-in with a temporary password asks for a new one, with no axe violations", async () => {
    clearToken();
    try {
      const r = await check("/sign-in", async () => {
        fireEvent.change(screen.getByLabelText(/^Email$/), { target: { value: "admin@kaldera.local" } });
        fireEvent.change(screen.getByLabelText(/^(Password|Kata sandi)$/), { target: { value: "temporary" } });
        fireEvent.click(screen.getByRole("button", { name: /^(Sign in|Masuk)$/ }));
        await screen.findByRole("heading", { name: /^(Choose your own password|Buat kata sandi Anda sendiri)$/ });
        fireEvent.change(screen.getByLabelText(/^(New password|Kata sandi baru)$/), { target: { value: "short" } });
        fireEvent.change(screen.getByLabelText(/^(Repeat the new password|Ulangi kata sandi baru)$/), { target: { value: "short" } });
        fireEvent.click(screen.getByRole("button", { name: /^(Set password and continue|Simpan kata sandi dan lanjutkan)$/ }));
        await screen.findByText(/^(Use at least 12 characters|Gunakan minimal 12 karakter)\.$/);
      });
      expect(r.violations).toEqual([]);
      expect(r.h1s).toBe(1);
    } finally {
      setToken("test-token");
    }
  }, 120_000);

  it("/access/users shows a new account's temporary password, with no axe violations", async () => {
    const r = await check("/access/users", async () => {
      fireEvent.change(await screen.findByLabelText(/^Email$/), { target: { value: "new@kaldera.local" } });
      fireEvent.click(screen.getByRole("button", { name: /^(Create user|Buat pengguna)$/ }));
      await screen.findByText("p4hd-8xkn-2mwq-6tcz");
    });
    expect(r.crashed).toBeNull();
    expect(r.violations).toEqual([]);
  }, 120_000);

  it("/access/users/intern with a password just reset and the disable confirmation open has no axe violations", async () => {
    const r = await check("/access/users/intern%40kaldera.local", async () => {
      const name = /^(Reset password|Atur ulang kata sandi)$/;
      fireEvent.click(await screen.findByRole("button", { name }));
      fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name }));
      await screen.findByText("k7mq-2vtx-9hsd-4wbn");
      fireEvent.click(await screen.findByRole("button", { name: /^(Disable account|Nonaktifkan akun)$/ }));
      await screen.findByRole("alertdialog");
    });
    expect(r.crashed).toBeNull();
    expect(r.violations).toEqual([]);
  }, 120_000);

  it("/access/users/admin with a session's end confirmation open has no axe violations", async () => {
    const r = await check("/access/users/admin%40kaldera.local", async () => {
      fireEvent.click(await screen.findByRole("button", { name: /203\.0\.113\.9$/ }));
      await screen.findByRole("alertdialog");
    });
    expect(r.crashed).toBeNull();
    expect(r.violations).toEqual([]);
  }, 120_000);
  // end mfa

  it.each(["quiet", "proposed"] as const)("/eruption (%s) with its dialog open has no axe violations", async (scene) => {
    eruptionScene = scene;
    try {
      const r = await check("/eruption", async () => {
        const buttons = await screen.findAllByRole("button", { name: /^(Declare an eruption|Nyatakan erupsi)$/ }, { timeout: 30_000 });
        fireEvent.click(buttons[0]!);
        await screen.findByRole("dialog");
      });
      expect(r.crashed).toBeNull();
      expect(r.violations).toEqual([]);
    } finally {
      eruptionScene = "erupting";
    }
  }, 120_000);

  it.each(["/correlate/new?template=overview", "/correlate/boards/brd-1", "/correlate/boards/tpl-1"])("%s with its lanes drawn has no axe violations", async (path) => {
    correlateScene = true;
    const width = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(900);
    try {
      const r = await check(path);
      expect(r.crashed).toBeNull();
      expect(r.violations).toEqual([]);
      expect(r.h1s).toBe(1);
    } finally {
      width.mockRestore();
      correlateScene = false;
    }
  }, 120_000);

  it.each(PAGES)("%s has no axe violations and one h1", async (path) => {
    const r = await check(path);
    expect(r.crashed).toBeNull();
    expect(r.violations).toEqual([]);
    expect(r.h1s).toBe(1);
    expect(r.passes).toBeGreaterThan(0);
  }, 120_000);
});
