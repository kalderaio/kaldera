import type { PlanTemplate } from "../api/schemas";

/** Plan templates the service offers. Task offsets are days from the plan's start. */
export const TEMPLATES: PlanTemplate[] = [
  {
    id: "tpl-gnss-campaign",
    title: "GNSS campaign",
    kind: "gnss",
    description: "Occupy benchmarks with campaign receivers for at least two sessions each, then process baselines against the reference station.",
    duration_days: 14,
    tasks: [
      { key: "prep", title: "Check and charge receivers, update firmware", kind: "task", offset_days: 0, duration_days: 2, estimate_hours: 6, milestone: false, depends_on: [] },
      { key: "permit", title: "Confirm access permits and escort", kind: "admin", offset_days: 0, duration_days: 3, estimate_hours: 2, milestone: false, depends_on: [] },
      { key: "occupy", title: "Occupy benchmarks (two 8 h sessions each)", kind: "field_survey", offset_days: 3, duration_days: 6, estimate_hours: 48, milestone: false, depends_on: ["prep", "permit"] },
      { key: "process", title: "Process baselines and compare with last campaign", kind: "data_processing", offset_days: 9, duration_days: 4, estimate_hours: 16, milestone: false, depends_on: ["occupy"] },
      { key: "report", title: "Campaign report", kind: "admin", offset_days: 14, duration_days: 0, estimate_hours: 4, milestone: true, depends_on: ["process"] },
    ],
    equipment: ["Campaign GNSS receiver", "Choke-ring antenna", "Tripod and tribrach", "12 V battery", "Solar panel 50 W"],
    risks: ["Weather closes the access road", "Activity rises and the danger zone widens", "Receiver fails in the field"],
  },
  {
    id: "tpl-station-service",
    title: "Quarterly station service",
    kind: "other",
    description: "Visit every station in turn: power, sensors, radio and site, with the maintenance checklists recorded on the way.",
    duration_days: 10,
    tasks: [
      { key: "spares", title: "Pack spares and consumables", kind: "task", offset_days: 0, duration_days: 1, estimate_hours: 3, milestone: false, depends_on: [] },
      { key: "visit", title: "Service stations (power, sensors, radio, site)", kind: "maintenance", offset_days: 1, duration_days: 7, estimate_hours: 40, milestone: false, depends_on: ["spares"] },
      { key: "check", title: "Check data completeness after the visits", kind: "data_processing", offset_days: 8, duration_days: 2, estimate_hours: 4, milestone: false, depends_on: ["visit"] },
      { key: "done", title: "Service round complete", kind: "admin", offset_days: 10, duration_days: 0, estimate_hours: 1, milestone: true, depends_on: ["check"] },
    ],
    equipment: ["Spare batteries", "Charge controller", "Radio and antenna", "Cable kit", "Brush cutter"],
    risks: ["Access track washed out", "Spare parts out of stock"],
  },
  {
    id: "tpl-gas-sampling",
    title: "Gas sampling",
    kind: "gas_sampling",
    description: "Direct sampling at fumaroles with evacuated bottles, field measurements, then laboratory analysis.",
    duration_days: 5,
    tasks: [
      { key: "bottles", title: "Prepare evacuated sampling bottles", kind: "task", offset_days: 0, duration_days: 1, estimate_hours: 4, milestone: false, depends_on: [] },
      { key: "safety", title: "Safety briefing and gas masks check", kind: "admin", offset_days: 0, duration_days: 1, estimate_hours: 1, milestone: false, depends_on: [] },
      { key: "sample", title: "Sample fumaroles and measure temperature", kind: "field_survey", offset_days: 1, duration_days: 2, estimate_hours: 16, milestone: false, depends_on: ["bottles", "safety"] },
      { key: "lab", title: "Laboratory analysis", kind: "data_processing", offset_days: 3, duration_days: 2, estimate_hours: 10, milestone: false, depends_on: ["sample"] },
      { key: "results", title: "Results reported", kind: "admin", offset_days: 5, duration_days: 0, estimate_hours: 2, milestone: true, depends_on: ["lab"] },
    ],
    equipment: ["Evacuated bottles", "Titanium tube", "Thermocouple", "Gas masks", "Portable multigas"],
    risks: ["High SO₂ concentration at the vent", "Sudden steam explosion"],
  },
];
