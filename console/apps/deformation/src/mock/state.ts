import { mockStore } from "@openkaldera/sdk";
import type { DeformationEvent, EdmMeasurement, ModelRun } from "../api/schemas";

/** A seeded event keeps its place relative to today (the sample data moves with the calendar); others are absolute. */
export type StoredEvent = Omit<DeformationEvent, "name" | "at"> & { at?: string; offset_days?: number; offset_hours?: number };
export type StoredModel = Omit<ModelRun, "name">;
export type StoredMeasurement = Omit<EdmMeasurement, "name">;

export type DeformationState = {
  events: StoredEvent[];
  models: StoredModel[];
  measurements: StoredMeasurement[];
  /** Ids of sample measurements someone deleted. */
  deleted: string[];
  /** Set once the seeded model run exists (it needs the handlers, so it is made on first use). */
  modelsSeeded: boolean;
};

const seededAt = "2026-01-05T08:00:00.000Z";
const seed = (): DeformationState => ({
  events: [
    { id: "ev-antenna-st03", kind: "antenna_change", offset_days: -200, offset_hours: 2, stations: ["ST03"], title: "Antenna replaced after lightning damage", notes: "New choke ring CR-3 mounted on the same monument; height measured to the reference point.", step: true, created_by: "analyst@kaldera.local", created_at: seededAt, updated_at: seededAt },
    { id: "ev-quake-regional", kind: "earthquake", offset_days: -310, offset_hours: 9, stations: [], title: "Regional earthquake M 6.1, 140 km south", notes: "Small coseismic offset at every station, including the reference.", step: true, created_by: "analyst@kaldera.local", created_at: seededAt, updated_at: seededAt },
    { id: "ev-onset", kind: "eruption", offset_days: -140, offset_hours: 0, stations: [], title: "Onset of summit inflation", notes: "Radial outward motion and uplift began at the summit stations; seismicity rose two weeks later.", step: false, created_by: "analyst@kaldera.local", created_at: seededAt, updated_at: seededAt },
    { id: "ev-st04-power", kind: "data_gap", offset_days: -75, offset_hours: 6, stations: ["ST04"], title: "Solar charge controller failure", notes: "No data until the controller was replaced.", step: false, created_by: "operator@kaldera.local", created_at: seededAt, updated_at: seededAt },
    { id: "ev-st04-fix", kind: "maintenance", offset_days: -63, offset_hours: 3, stations: ["ST04"], title: "Charge controller replaced", notes: "", step: false, created_by: "operator@kaldera.local", created_at: seededAt, updated_at: seededAt },
    { id: "ev-st01-firmware", kind: "receiver_change", offset_days: -45, offset_hours: 4, stations: ["ST01"], title: "Receiver firmware 5.2 installed", notes: "No antenna or height change; no offset expected.", step: false, created_by: "operator@kaldera.local", created_at: seededAt, updated_at: seededAt },
    { id: "ev-st06-outage", kind: "data_gap", offset_days: -4, offset_hours: 1, stations: ["ST06"], title: "ST06 stopped sending", notes: "Radio link down; a visit is planned.", step: false, created_by: "operator@kaldera.local", created_at: seededAt, updated_at: seededAt },
  ],
  models: [],
  measurements: [],
  deleted: [],
  modelsSeeded: false,
});

export const deformationStore = mockStore<DeformationState>("deformation.v1", seed);
