import { resourceName } from "@openkaldera/sdk";
import type { Person, Task } from "../api/schemas";
import { addDays, dayOf, parseDay, type Day } from "../model/dates";
import { addInterval } from "../model/maintenance";
import type { IntervalUnit, TaskKind } from "../model/domain";
import type { PlannerState, StoredPlan, StoredSchedule } from "./state";

/** Sample people: the demo sign-ins and fictional colleagues. */
const ME = "admin@kaldera.local";
const ANALYST = "analyst@kaldera.local";
const INTERN = "intern@kaldera.local";
const AYU = "ayu.lestari@example.org";
const BIMA = "bima.santoso@example.org";
const CITRA = "citra.wulandari@example.org";
const DIMAS = "dimas.pratama@example.org";
const EKA = "eka.putri@example.org";
const FAJAR = "fajar.nugroho@example.org";

const isoAt = (day: Day, hour = 9) => {
  const d = parseDay(day);
  d.setHours(hour);
  return d.toISOString();
};

export function seedState(now: number): PlannerState {
  const T = dayOf(now);
  const d = (n: number) => addDays(T, n);
  let seq = 0;
  const id = (p: string) => `${p}-${String(++seq).padStart(4, "0")}`;

  const directory: Person[] = [
    { name: "", email: ME, display_name: "Demo Admin", team: "Instrumentation", title: "Head of instrumentation", capacity_hours: 32, absences: [] },
    { name: "", email: ANALYST, display_name: "Demo Analyst", team: "Seismology", title: "Seismic analyst", capacity_hours: 40, absences: [] },
    { name: "", email: "viewer@kaldera.local", display_name: "Demo Viewer", team: "Management", title: "Observer", capacity_hours: 0, absences: [] },
    { name: "", email: INTERN, display_name: "Demo Intern", team: "Geodesy", title: "Intern", capacity_hours: 24, absences: [] },
    { name: "", email: AYU, display_name: "Ayu Lestari", team: "Geodesy", title: "Geodetic surveyor", capacity_hours: 40, absences: [{ id: id("abs"), kind: "field", from: d(14), to: d(20), note: "EDM remeasurement" }] },
    { name: "", email: BIMA, display_name: "Bima Santoso", team: "Instrumentation", title: "Field technician", capacity_hours: 40, absences: [{ id: id("abs"), kind: "leave", from: d(3), to: d(7), note: "Annual leave" }] },
    { name: "", email: CITRA, display_name: "Citra Wulandari", team: "Geochemistry", title: "Head of geochemistry", capacity_hours: 36, absences: [{ id: id("abs"), kind: "training", from: d(-2), to: d(1), note: "Lab safety course" }] },
    { name: "", email: DIMAS, display_name: "Dimas Pratama", team: "Geology", title: "Field geologist", capacity_hours: 40, absences: [] },
    { name: "", email: EKA, display_name: "Eka Putri", team: "Geodesy", title: "Deformation specialist", capacity_hours: 40, absences: [] },
    { name: "", email: FAJAR, display_name: "Fajar Nugroho", team: "Instrumentation", title: "Technician and driver", capacity_hours: 40, absences: [] },
  ];
  const people = directory.map((p) => ({ ...p, name: resourceName("planner_person", p.email) ?? "" }));

  const tasks: Task[] = [];
  type TaskSeed = Partial<Task> & { title: string; kind: TaskKind };
  const add = (t: TaskSeed): Task => {
    const tid = t.id ?? id("t");
    // Created a week or two before the work starts, never in the future.
    const anchor = t.start ?? t.due ?? T;
    const guess = addDays(anchor, -(6 + (tasks.length % 9)));
    const createdDay = t.created_at ? t.created_at.slice(0, 10) : guess < T ? guess : d(-1);
    const created = t.created_at ?? isoAt(createdDay);
    const task: Task = {
      name: resourceName("planner_task", tid) ?? "",
      id: tid,
      description: "",
      status: "todo",
      priority: "normal",
      assignees: [],
      watchers: [],
      start: null,
      due: null,
      stations: [],
      sites: [],
      assets: [],
      plan_id: "",
      schedule_id: "",
      parent_id: "",
      depends_on: [],
      milestone: false,
      estimate_hours: 0,
      logged_hours: 0,
      time_entries: [],
      checklist: [],
      links: [],
      comments: [],
      activity: [],
      recurrence: null,
      blocked_reason: "",
      created_by: ME,
      updated_at: created,
      completed_at: null,
      ...t,
      created_at: created,
    };
    task.activity = [{ id: id("a"), at: created, by: task.created_by, kind: "created", from: "", to: "" }, ...task.activity];
    if (task.status === "done" && !task.completed_at) task.completed_at = task.due ?? T;
    task.logged_hours = task.time_entries.reduce((s, e) => s + e.hours, 0);
    tasks.push(task);
    return task;
  };
  const log = (by: string, day: Day, hours: number, note = "") => ({ id: id("te"), by, at: isoAt(day, 16), day, hours, note });
  const items = (...texts: [string, boolean][]) => texts.map(([text, done]) => ({ id: id("ci"), text, done }));

  // The GNSS campaign in progress, with its tasks and their dependencies.
  const gnss = "plan-gnss-summit";
  const prep = add({ title: "Check and charge campaign receivers", kind: "task", status: "done", priority: "high", assignees: [FAJAR], start: d(-9), due: d(-7), plan_id: gnss, estimate_hours: 6, time_entries: [log(FAJAR, d(-8), 5)], completed_at: d(-7) });
  const permit = add({ title: "Confirm access permits with the park office", kind: "admin", status: "done", assignees: [ME], start: d(-9), due: d(-6), plan_id: gnss, estimate_hours: 2, time_entries: [log(ME, d(-7), 1.5)], completed_at: d(-6) });
  const occ1 = add({ title: "Occupy benchmark BM-W1 near ST01", kind: "field_survey", status: "done", assignees: [AYU, EKA], start: d(-5), due: d(-4), stations: ["ST01"], plan_id: gnss, depends_on: [prep.id, permit.id], estimate_hours: 16, time_entries: [log(AYU, d(-5), 8), log(EKA, d(-4), 8)], completed_at: d(-4) });
  const occ2 = add({
    title: "Occupy benchmark BM-E2 near ST02", kind: "field_survey", status: "in_progress", priority: "high", assignees: [AYU, EKA], start: d(-2), due: d(0), stations: ["ST02"], plan_id: gnss, depends_on: [occ1.id], estimate_hours: 16,
    time_entries: [log(AYU, d(-1), 8)], checklist: items(["Session 1 (8 h)", true], ["Session 2 (8 h)", false], ["Antenna height measured three times", true]),
    comments: [{ id: id("c"), by: EKA, at: isoAt(d(-1), 17), body: "First session logged cleanly. @ayu.lestari can you bring the spare tribrach tomorrow?", mentions: [AYU] }],
  });
  const occ3 = add({ title: "Occupy benchmark BM-S3 near ST03", kind: "field_survey", assignees: [EKA, INTERN], start: d(1), due: d(3), stations: ["ST03"], plan_id: gnss, depends_on: [occ2.id], estimate_hours: 16 });
  const occ4 = add({ title: "Occupy benchmark BM-N4 near ST04", kind: "field_survey", status: "blocked", priority: "high", assignees: [AYU], start: d(2), due: d(4), stations: ["ST04"], plan_id: gnss, depends_on: [occ2.id], estimate_hours: 16, blocked_reason: "Northern access track closed after the landslide; waiting for the district to clear it." });
  const proc = add({ title: "Process baselines against the reference station", kind: "data_processing", assignees: [EKA], start: d(5), due: d(8), plan_id: gnss, depends_on: [occ3.id, occ4.id], estimate_hours: 16 });
  add({ title: "Campaign report", kind: "admin", assignees: [ME], due: d(9), plan_id: gnss, depends_on: [proc.id], estimate_hours: 4, milestone: true, watchers: [CITRA] });

  // The approved quarterly service: tasks not started yet.
  const svc = "plan-station-service";
  const spares = add({ title: "Pack spares and consumables", kind: "task", assignees: [BIMA], start: d(5), due: d(5), plan_id: svc, estimate_hours: 3 });
  const visit = add({ title: "Service stations ST01–ST06", kind: "maintenance", assignees: [BIMA, FAJAR], start: d(6), due: d(12), plan_id: svc, depends_on: [spares.id], estimate_hours: 40, stations: ["ST01", "ST02", "ST03", "ST04", "ST05", "ST06"] });
  add({ title: "Service round complete", kind: "admin", assignees: [ME], due: d(15), plan_id: svc, depends_on: [visit.id], milestone: true, estimate_hours: 1 });

  // The finished geology mapping.
  const geo = "plan-geology-lava";
  add({ title: "Map the new lava deposit margins", kind: "field_survey", status: "done", assignees: [DIMAS], start: d(-60), due: d(-50), plan_id: geo, estimate_hours: 40, time_entries: [log(DIMAS, d(-55), 38)], created_at: isoAt(d(-70)), completed_at: d(-51) });
  add({ title: "Digitise the map and publish the layer", kind: "data_processing", status: "done", assignees: [DIMAS, INTERN], start: d(-49), due: d(-42), plan_id: geo, estimate_hours: 12, time_entries: [log(INTERN, d(-45), 10)], created_at: isoAt(d(-70)), completed_at: d(-43) });

  // Everyday work, mine and others'.
  const radio = add({
    id: "task-radio-st05",
    title: "Install new radio at ST05", kind: "installation", status: "in_progress", priority: "high", assignees: [ME, FAJAR], watchers: [ANALYST], start: d(-3), due: d(2), stations: ["ST05"], estimate_hours: 12,
    description: "The old 900 MHz radio drops packets in the afternoon heat. Replace it with the new unit and re-aim the antenna towards the post.",
    links: [{ id: id("l"), title: "Radio configuration sheet", url: "https://example.org/docs/radio-st05" }],
    time_entries: [log(ME, d(-2), 3, "Bench configuration")],
  });
  add({ title: "Configure the radio on the bench", kind: "task", status: "done", assignees: [ME], due: d(-2), parent_id: radio.id, stations: ["ST05"], estimate_hours: 3, completed_at: d(-2) });
  add({ title: "Mount and aim the antenna", kind: "installation", assignees: [FAJAR], due: d(1), parent_id: radio.id, stations: ["ST05"], estimate_hours: 4 });
  add({ title: "Confirm packet loss below 1 % for a day", kind: "inspection", assignees: [ME], due: d(2), parent_id: radio.id, stations: ["ST05"], estimate_hours: 1 });

  add({ title: "Replace battery at ST03", kind: "repair", status: "todo", priority: "urgent", assignees: [ME], due: d(-2), stations: ["ST03"], estimate_hours: 4, description: "Battery voltage falls below 11.8 V every night." });
  add({ title: "Review last week's data completeness", kind: "data_processing", assignees: [ME], due: d(0), estimate_hours: 2, recurrence: { every: 1, unit: "week" } });
  add({ title: "Approve intern picking exercises", kind: "admin", status: "in_progress", assignees: [ME], due: d(1), estimate_hours: 3 });
  add({ title: "Order spare charge controllers", kind: "admin", status: "blocked", priority: "high", assignees: [ME], due: d(4), estimate_hours: 1, blocked_reason: "Waiting for the supplier's quotation." });
  add({ title: "Inspect tiltmeter vault at ST04", kind: "inspection", assignees: [BIMA], due: d(-1), stations: ["ST04"], estimate_hours: 3 });
  add({ title: "Update station metadata after the sensor swap", kind: "data_processing", assignees: [ANALYST], due: d(3), stations: ["ST02"], estimate_hours: 2 });
  add({ title: "Clear vegetation around the solar panels at ST06", kind: "maintenance", assignees: [FAJAR], due: d(6), stations: ["ST06"], estimate_hours: 5 });
  add({ title: "Prepare monthly activity summary", kind: "admin", assignees: [ANALYST, CITRA], due: d(7), estimate_hours: 6 });
  add({ title: "Calibrate multigas sensor", kind: "maintenance", assignees: [CITRA], due: d(10), estimate_hours: 4, priority: "low" });
  add({ title: "Survey the rockfall scar on the southern flank", kind: "field_survey", assignees: [DIMAS], due: d(11), stations: ["ST03"], estimate_hours: 10 });
  add({ title: "Write the procedure for camera lens cleaning", kind: "admin", assignees: [], due: d(18), estimate_hours: 2, priority: "low" });
  add({ title: "Check lightning protection grounding", kind: "inspection", assignees: [], due: d(9), stations: ["ST01", "ST02"], estimate_hours: 4 });

  // Completed work over the last eight weeks, for the trends.
  const past = ["Swap failed SD card", "Re-level the tiltmeter", "Clean the camera housing", "Replace solar charge controller", "Retrieve campaign data", "Check radio repeater", "Tighten guy wires", "Update the contact list", "Restart the digitiser", "Replace the fuse", "Upload calibration sheets", "Clean the rain gauge"];
  for (let i = 0; i < 22; i++) {
    const created = d(-56 + i * 2);
    const due = addDays(created, 5);
    const done = addDays(created, 3 + (i % 5));
    const who = [ME, BIMA, FAJAR, ANALYST, EKA][i % 5]!;
    add({ title: past[i % past.length]!, kind: (["repair", "maintenance", "inspection", "task"] as const)[i % 4], status: "done", assignees: [who], due, created_at: isoAt(created), completed_at: done, stations: [`ST0${(i % 6) + 1}`], estimate_hours: 2 + (i % 4), time_entries: [log(who, done, 2 + (i % 3))] });
  }

  const plans: StoredPlan[] = [
    plan(gnss, {
      title: "Summit GNSS campaign, dry season", kind: "gnss", status: "in_progress", start: d(-9), end: d(9), baseline_start: d(-11), baseline_end: d(7), template_id: "tpl-gnss-campaign",
      objectives: "Measure the inflation of the summit since the last campaign at four benchmarks, with two 8-hour sessions each, to within 5 mm horizontally.",
      team: [{ email: ME, role: "lead" }, { email: AYU, role: "surveyor" }, { email: EKA, role: "surveyor" }, { email: INTERN, role: "surveyor" }, { email: FAJAR, role: "driver" }],
      stations: ["ST01", "ST02", "ST03", "ST04"],
      equipment: [eq("Campaign GNSS receiver", 4, true), eq("Choke-ring antenna", 4, true), eq("Tripod and tribrach", 4, true), eq("12 V battery", 8, true), eq("Solar panel 50 W", 2, false)],
      logistics: "Base at the western observation post. Leave at 05:00 to reach the benchmarks before the clouds. Radio check-in every two hours on the field channel.",
      risks: [risk("Weather closes the access road", 3, 4, "Keep two spare days at the end of the window.", AYU, "open"), risk("Activity rises and the danger zone widens", 2, 5, "Follow the daily activity report; abandon benchmarks inside the zone.", ME, "open"), risk("Receiver fails in the field", 2, 3, "Carry a fifth receiver.", FAJAR, "mitigated")],
      reviews: [review(ME, d(-20), "submit", "draft", "proposed", ""), review(CITRA, d(-12), "approve", "proposed", "approved", "Approved. Keep the escort informed of daily positions."), review(ME, d(-9), "start", "approved", "in_progress", "")],
      approved_by: CITRA, approved_at: d(-12), created_by: ME, created_at: isoAt(d(-25)),
    }),
    plan("plan-edm-south", {
      title: "EDM line remeasurement, southern flank", kind: "edm", status: "proposed", start: d(14), end: d(20),
      objectives: "Remeasure the six EDM lines from the southern reflector array to compare with the GNSS results.",
      team: [{ email: AYU, role: "lead" }, { email: DIMAS, role: "surveyor" }, { email: FAJAR, role: "driver" }],
      stations: ["ST03", "ST05"], equipment: [eq("Total station", 1, false), eq("Reflector prism set", 6, false), eq("Meteorological sensor", 1, false)],
      logistics: "Two vehicles. Night camping at the southern post.",
      risks: [risk("Reflectors damaged by ash", 3, 3, "Bring two spare prisms.", AYU, "open")],
      reviews: [review(AYU, d(-1), "submit", "draft", "proposed", "Ready for review; dates fit the dry season window.")],
      created_by: AYU, created_at: isoAt(d(-6)),
    }),
    plan("plan-gas-q1", {
      title: "Summit fumarole gas sampling", kind: "gas_sampling", status: "draft", start: d(30), end: d(34), template_id: "tpl-gas-sampling",
      objectives: "Sample the three main fumaroles for CO₂/SO₂ ratio and temperature.",
      team: [{ email: CITRA, role: "lead" }], stations: ["ST01"], equipment: [eq("Evacuated bottles", 12, false), eq("Gas masks", 4, false)], logistics: "",
      risks: [risk("High SO₂ concentration at the vent", 4, 4, "Masks, wind check, never alone.", CITRA, "open")],
      created_by: ME, created_at: isoAt(d(-3)),
    }),
    plan(svc, {
      title: "Quarterly station service", kind: "other", status: "approved", start: d(5), end: d(15), baseline_start: d(5), baseline_end: d(15), template_id: "tpl-station-service",
      objectives: "Service every station: power, sensors, radio and site.", team: [{ email: BIMA, role: "lead" }, { email: FAJAR, role: "technician" }, { email: ME, role: "technician" }],
      stations: ["ST01", "ST02", "ST03", "ST04", "ST05", "ST06"], equipment: [eq("Spare batteries", 4, false), eq("Cable kit", 1, true)], logistics: "One vehicle; two stations a day.",
      risks: [risk("Access track washed out", 2, 3, "Check with the post before leaving.", BIMA, "open")],
      reviews: [review(BIMA, d(-8), "submit", "draft", "proposed", ""), review(CITRA, d(-6), "approve", "proposed", "approved", "")],
      approved_by: CITRA, approved_at: d(-6), created_by: BIMA, created_at: isoAt(d(-10)),
    }),
    plan(geo, {
      title: "Mapping of new lava deposits", kind: "geology_mapping", status: "done", start: d(-60), end: d(-42), baseline_start: d(-60), baseline_end: d(-45),
      objectives: "Map the margins and thickness of the deposits from the last lava flow.", team: [{ email: DIMAS, role: "lead" }, { email: INTERN, role: "analyst" }],
      stations: ["ST03"], equipment: [eq("Handheld GNSS", 1, true), eq("Drone", 1, true)], logistics: "",
      reviews: [review(DIMAS, d(-66), "submit", "draft", "proposed", ""), review(CITRA, d(-64), "approve", "proposed", "approved", ""), review(DIMAS, d(-60), "start", "approved", "in_progress", ""), review(DIMAS, d(-42), "complete", "in_progress", "done", "")],
      approved_by: CITRA, approved_at: d(-64), created_by: DIMAS, created_at: isoAt(d(-70)),
    }),
  ];

  function plan(pid: string, p: Partial<StoredPlan> & Pick<StoredPlan, "title" | "kind" | "status" | "start" | "end">): StoredPlan {
    return {
      name: resourceName("survey_plan", pid) ?? "", id: pid, objectives: "", baseline_start: null, baseline_end: null, team: [], stations: [], equipment: [], logistics: "", risks: [], reviews: [],
      approved_by: "", approved_at: null, template_id: "", created_at: isoAt(d(-20)), created_by: ME, updated_at: isoAt(d(-1)), ...p,
    };
  }
  function eq(item: string, quantity: number, packed: boolean) {
    return { id: id("eq"), item, quantity, packed };
  }
  function risk(title: string, likelihood: number, impact: number, mitigation: string, owner: string, status: "open" | "mitigated" | "closed") {
    return { id: id("r"), title, likelihood, impact, mitigation, owner, status };
  }
  function review(by: string, day: Day, action: string, from: string, to: string, comment: string) {
    return { id: id("rv"), at: isoAt(day, 10), by, action, from, to, comment };
  }

  // Maintenance schedules: how long ago each was last done decides its state today.
  const schedules: StoredSchedule[] = [];
  const sched = (station: string, title: string, every: number, unit: IntervalUnit, ago: number | null, assignee: string, checklist: string[], hours: number, lateEvery = 4, fixedId?: string) => {
    const sid = fixedId ?? id("ms");
    const lastDone = ago === null ? null : d(-ago);
    const logs = [];
    if (lastDone) {
      // Walk back through earlier visits: some late, most on time.
      let day = lastDone;
      for (let k = 0; k < 14; k++) {
        const prevDone = addInterval(day, -every, unit);
        if (prevDone < d(-400)) break;
        const late = k % lateEvery === 1;
        const due = late ? addDays(day, -6) : addDays(day, 2);
        logs.push({ id: id("ml"), day, by: assignee, at: isoAt(day, 14), notes: late ? "Visit postponed: access road closed." : "", due, on_time: day <= due, results: checklist.map((text, i) => ({ text, ok: !(late && i === 0) })), task_id: "", registry_status: "skipped" as const, registry_event_id: "" });
        day = prevDone;
      }
    }
    schedules.push({
      name: resourceName("maintenance_schedule", sid) ?? "", id: sid, station, site_id: `site-${station.toLowerCase()}`, asset_id: "", auto_open_days: 0, work_type: "inspection", title, description: "", every, unit, checklist, default_assignee: assignee, estimate_hours: hours,
      last_done: lastDone, open_task_id: "", log: logs, created_at: isoAt(d(-400)), updated_at: isoAt(lastDone ?? d(-30)),
    });
    return sid;
  };
  const power = ["Battery voltage at rest above 12.4 V", "Charge controller log has no faults", "Solar panel clean and undamaged", "Terminals free of corrosion"];
  const seis = ["Mass positions within ±20 %", "Vault dry, lid sealed", "Cable glands tight", "Timing locked (GPS)"];
  const gnssList = ["Antenna fixed, no movement", "Cable undamaged", "Receiver logging at 1 Hz"];
  const radioList = ["RSSI better than −75 dBm", "Antenna aligned and fixed", "Lightning arrester intact"];
  const site = ["Vegetation cleared 3 m around", "Fence intact", "Signage readable"];
  sched("ST01", "Power system check", 1, "month", 20, FAJAR, power, 2);
  sched("ST01", "Seismometer and vault check", 3, "month", 40, BIMA, seis, 3);
  sched("ST01", "GNSS antenna inspection", 6, "month", 170, AYU, gnssList, 2, 3);
  sched("ST02", "Power system check", 1, "month", 36, FAJAR, power, 2);
  sched("ST02", "Radio link check", 6, "month", 60, ME, radioList, 2);
  const st03power = sched("ST03", "Power system check", 1, "month", 41, BIMA, power, 2, 2, "ms-st03-power");
  sched("ST03", "Seismometer and vault check", 3, "month", 85, BIMA, seis, 3);
  sched("ST04", "Tiltmeter levelling", 2, "month", 50, BIMA, ["Bubble centred", "Output within ±100 µrad", "Vault temperature logged"], 3, 3);
  sched("ST04", "Site clearing", 3, "month", 30, FAJAR, site, 4);
  sched("ST05", "Power system check", 1, "month", 10, FAJAR, power, 2);
  sched("ST05", "Radio link check", 6, "month", 178, ME, radioList, 2);
  sched("ST06", "Power system check", 1, "month", 5, FAJAR, power, 2);
  sched("ST06", "Camera lens cleaning", 2, "week", null, FAJAR, ["Lens clean", "Housing sealed"], 1);

  // ST03's power check is overdue and already has an open task.
  const overdueTask = add({ title: "Power system check (ST03)", kind: "maintenance", status: "todo", priority: "high", assignees: [BIMA], due: addInterval(d(-41), 1, "month"), stations: ["ST03"], schedule_id: st03power, estimate_hours: 2, checklist: items(...power.map((p) => [p, false] as [string, boolean])) });
  schedules.find((s) => s.id === st03power)!.open_task_id = overdueTask.id;

  const notifications = [
    { id: id("n"), at: isoAt(d(-1), 17), kind: "mention", by: EKA, task_id: occ2.id, plan_id: "", title: occ2.title, doc_id: "", read: false, to: AYU },
    { id: id("n"), at: isoAt(d(-1), 10), kind: "plan_submitted", by: AYU, task_id: "", plan_id: "plan-edm-south", title: "EDM line remeasurement, southern flank", doc_id: "", read: false, to: ME },
    { id: id("n"), at: isoAt(d(-3), 9), kind: "assigned", by: ME, task_id: radio.id, plan_id: "", title: radio.title, doc_id: "", read: true, to: FAJAR },
  ];

  return { people, tasks, plans, schedules, views: [], notifications };
}
