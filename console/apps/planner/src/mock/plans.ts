import { MockError, mockId, reply, resourceName, type MockApi } from "@openkaldera/sdk";
import { addDays, daysBetween } from "../model/dates";
import { PLAN_ACTION_TARGET, PLAN_FLOW, PLAN_KINDS, RISK_STATUSES, TEAM_ROLES, isPlanEditable, type PlanAction } from "../model/domain";
import { actor, asBody, bad, checkPeople, conflict, dayField, findPlan, forbidden, notFound, notify, nowIso, number, oneOf, planOut, strings, text, todayDay, type Body } from "./common";
import { createTask } from "./tasks";
import { plannerStore, type PlannerState, type StoredPlan } from "./state";
import { TEMPLATES } from "./templates";

/** Who hears that a plan waits for review; the service asks IAM for the holders of planner.plans.approve. */
const REVIEWERS = ["admin@kaldera.local", "citra.wulandari@example.org"];

const FIELDS = ["title", "kind", "objectives", "start", "end", "team", "stations", "equipment", "logistics", "risks", "template_id"];

function apply(s: PlannerState, p: StoredPlan, b: Body, isNew: boolean) {
  for (const k of Object.keys(b)) if (!FIELDS.includes(k) || (!isNew && k === "template_id")) bad(`unknown field ${k}`);
  const title = text(b, "title", { required: isNew, max: 200 });
  if (title !== undefined) p.title = title || bad("title is required");
  const kind = oneOf(b, "kind", PLAN_KINDS);
  if (kind) p.kind = kind;
  const objectives = text(b, "objectives", { max: 10_000 });
  if (objectives !== undefined) p.objectives = objectives;
  const logistics = text(b, "logistics", { max: 10_000 });
  if (logistics !== undefined) p.logistics = logistics;
  const start = dayField(b, "start");
  if (start !== undefined) p.start = start ?? bad("start is required");
  const end = dayField(b, "end");
  if (end !== undefined) p.end = end ?? bad("end is required");
  if (!p.start || !p.end) bad("start and end are required");
  if (p.start > p.end) bad("end is before start");
  if (daysBetween(p.start, p.end) > 366) bad("a plan spans at most a year");
  const stations = strings(b, "stations");
  if (stations) p.stations = stations;
  if (b.team !== undefined) {
    if (!Array.isArray(b.team)) bad("team must be a list");
    const team = (b.team as unknown[]).map((m) => {
      const x = asBody(m);
      return { email: text(x, "email", { required: true })!, role: oneOf(x, "role", TEAM_ROLES) ?? bad("team role is required") };
    });
    checkPeople(s, team.map((m) => m.email), "team");
    if (new Set(team.map((m) => m.email)).size !== team.length) bad("a person is in the team twice");
    p.team = team;
  }
  if (b.equipment !== undefined) {
    if (!Array.isArray(b.equipment) || b.equipment.length > 200) bad("equipment must be a list of at most 200 items");
    p.equipment = (b.equipment as unknown[]).map((e) => {
      const x = asBody(e);
      return { id: typeof x.id === "string" && x.id ? x.id : mockId("eq"), item: text(x, "item", { required: true, max: 200 })!, quantity: number(x, "quantity", 1, 10_000) ?? 1, packed: x.packed === true };
    });
  }
  if (b.risks !== undefined) {
    if (!Array.isArray(b.risks) || b.risks.length > 100) bad("risks must be a list of at most 100 risks");
    p.risks = (b.risks as unknown[]).map((r) => {
      const x = asBody(r);
      const owner = text(x, "owner") ?? "";
      if (owner) checkPeople(s, [owner], "risk owner");
      return {
        id: typeof x.id === "string" && x.id ? x.id : mockId("r"),
        title: text(x, "title", { required: true, max: 300 })!,
        likelihood: Math.round(number(x, "likelihood", 1, 5) ?? bad("likelihood is required")),
        impact: Math.round(number(x, "impact", 1, 5) ?? bad("impact is required")),
        mitigation: text(x, "mitigation", { max: 2000 }) ?? "",
        owner,
        status: oneOf(x, "status", RISK_STATUSES) ?? "open",
      };
    });
  }
}

function createPlan(s: PlannerState, body: unknown): StoredPlan {
  const b = asBody(body);
  const id = mockId("plan");
  const at = nowIso();
  const tpl = typeof b.template_id === "string" && b.template_id ? (TEMPLATES.find((t) => t.id === b.template_id) ?? notFound("template")) : null;
  const start = typeof b.start === "string" ? b.start : todayDay();
  const p: StoredPlan = {
    id, name: resourceName("survey_plan", id) ?? "", title: "", kind: tpl?.kind ?? "other", status: "draft", objectives: tpl?.description ?? "", start, end: tpl ? addDays(start, tpl.duration_days) : start,
    baseline_start: null, baseline_end: null, team: [{ email: actor(), role: "lead" }], stations: [], logistics: "", reviews: [], approved_by: "", approved_at: null, template_id: tpl?.id ?? "",
    equipment: (tpl?.equipment ?? []).map((item) => ({ id: mockId("eq"), item, quantity: 1, packed: false })),
    risks: (tpl?.risks ?? []).map((title) => ({ id: mockId("r"), title, likelihood: 3, impact: 3, mitigation: "", owner: "", status: "open" as const })),
    created_at: at, created_by: actor(), updated_at: at,
  };
  apply(s, p, b, true);
  s.plans.push(p);
  if (tpl) {
    const byKey = new Map<string, string>();
    for (const tt of tpl.tasks) {
      const due = addDays(p.start, tt.offset_days + tt.duration_days);
      const t = createTask(s, {
        title: tt.title, kind: tt.kind, plan_id: p.id, start: tt.milestone ? null : addDays(p.start, tt.offset_days), due: due > p.end ? p.end : due, estimate_hours: tt.estimate_hours, milestone: tt.milestone,
        depends_on: tt.depends_on.map((k) => byKey.get(k)).filter(Boolean), stations: tt.kind === "field_survey" || tt.kind === "maintenance" ? p.stations : [],
      });
      byKey.set(tt.key, t.id);
    }
  }
  return p;
}

function act(s: PlannerState, p: StoredPlan, action: PlanAction, b: Body) {
  if (!PLAN_FLOW[p.status].includes(action)) conflict(`a ${p.status.replace("_", " ")} plan cannot be ${action === "submit" ? "submitted" : action + "ed"}`);
  const comment = text(b, "comment", { max: 4000 }) ?? "";
  if ((action === "reject" || action === "cancel") && !comment) bad("a reason is required");
  if (action === "submit") {
    if (!p.objectives.trim()) conflict("add objectives before submitting");
    if (!p.team.some((m) => m.role === "lead")) conflict("name a lead before submitting");
  }
  if (action === "approve") {
    const submitted = [...p.reviews].reverse().find((r) => r.action === "submit");
    if (submitted?.by === actor()) forbidden("you submitted this plan: another reviewer must approve it");
    p.approved_by = actor();
    p.approved_at = todayDay();
    p.baseline_start = p.start;
    p.baseline_end = p.end;
  }
  if (action === "complete") {
    const open = s.tasks.filter((t) => t.plan_id === p.id && !t.parent_id && t.status !== "done").length;
    if (open && b.force !== true) throw new MockError(409, `${open} task(s) are still open: finish them or complete the plan anyway`);
  }
  if (action === "reopen") {
    p.approved_by = "";
    p.approved_at = null;
  }
  const to = PLAN_ACTION_TARGET[action];
  p.reviews.push({ id: mockId("rv"), at: nowIso(), by: actor(), action, from: p.status, to, comment });
  p.status = to;
  p.updated_at = nowIso();
  const lead = p.team.filter((m) => m.role === "lead").map((m) => m.email);
  if (action === "submit") notify(s, REVIEWERS, { kind: "plan_submitted", plan_id: p.id, title: p.title });
  else notify(s, [p.created_by, ...lead], { kind: `plan_${action}`, plan_id: p.id, title: p.title });
}

export function registerPlans(api: MockApi) {
  const s0 = () => plannerStore.get();
  api.get("/templates", () => ({ templates: TEMPLATES.map((t) => ({ ...t, name: resourceName("plan_template", t.id) ?? "" })) }));
  api.get("/plans", ({ query }) => {
    const s = s0();
    const statuses = query.getAll("status");
    return { plans: s.plans.filter((p) => statuses.length === 0 || statuses.includes(p.status)).map((p) => planOut(s, p)) };
  });
  api.get("/plans/{id}", ({ params }) => planOut(s0(), findPlan(s0(), params.id!)));
  api.post("/plans", ({ body }) => {
    const s = structuredClone(s0());
    const p = createPlan(s, body);
    plannerStore.set(s);
    return reply(201, planOut(s, p));
  });
  api.patch("/plans/{id}", ({ params, body }) => {
    const s = structuredClone(s0());
    const p = findPlan(s, params.id!);
    if (!isPlanEditable(p.status)) conflict("a closed plan cannot be changed: reopen it first");
    apply(s, p, asBody(body), false);
    p.updated_at = nowIso();
    plannerStore.set(s);
    return planOut(s, p);
  });
  api.delete("/plans/{id}", ({ params }) => {
    const s = structuredClone(s0());
    const p = findPlan(s, params.id!);
    if (p.status !== "draft" && p.status !== "cancelled") conflict("only a draft or cancelled plan can be deleted");
    s.plans = s.plans.filter((x) => x.id !== p.id);
    const gone = new Set(s.tasks.filter((t) => t.plan_id === p.id).map((t) => t.id));
    s.tasks = s.tasks.filter((t) => !gone.has(t.id) && !gone.has(t.parent_id)).map((t) => (t.depends_on.some((d) => gone.has(d)) ? { ...t, depends_on: t.depends_on.filter((d) => !gone.has(d)) } : t));
    plannerStore.set(s);
    return reply(204);
  });
  for (const action of ["submit", "approve", "reject", "start", "complete", "cancel", "reopen"] as const) {
    api.post(`/plans/{id}/${action}`, ({ params, body }) => {
      const s = structuredClone(s0());
      const p = findPlan(s, params.id!);
      act(s, p, action, body === undefined ? {} : asBody(body));
      plannerStore.set(s);
      return planOut(s, p);
    });
  }
}
