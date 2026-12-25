import { mockId, reply, resourceName, type MockApi } from "@openkaldera/sdk";
import type { Person } from "../api/schemas";
import { ABSENCE_KINDS } from "../model/domain";
import { actor, asBody, bad, dayField, notFound, nowIso, oneOf, text } from "./common";
import { plannerStore, type PlannerState } from "./state";

/** The directory always includes the caller, as the service's does (it is built from the identity provider). */
function people(s: PlannerState): Person[] {
  const me = actor();
  if (s.people.some((p) => p.email === me)) return s.people;
  const display = me.split("@")[0]!.replace(/[._-]+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
  return [...s.people, { name: resourceName("planner_person", me) ?? "", email: me, display_name: display, team: "", title: "", capacity_hours: 40, absences: [] }];
}

export function registerPeople(api: MockApi) {
  const s0 = () => plannerStore.get();
  api.get("/people", () => ({ people: people(s0()) }));
  api.post("/people/{email}/absences", ({ params, body }) => {
    const s = structuredClone(s0());
    s.people = people(s);
    const p = s.people.find((x) => x.email === params.email) ?? notFound("person");
    const b = asBody(body);
    const from = dayField(b, "from") ?? bad("from is required");
    const to = dayField(b, "to") ?? bad("to is required");
    if (from > to) bad("to is before from");
    const a = { id: mockId("abs"), kind: oneOf(b, "kind", ABSENCE_KINDS) ?? bad("kind is required"), from, to, note: text(b, "note", { max: 300 }) ?? "" };
    p.absences = [...p.absences, a].sort((x, y) => x.from.localeCompare(y.from));
    plannerStore.set(s);
    return reply(201, p);
  });
  api.delete("/people/{email}/absences/{id}", ({ params }) => {
    const s = structuredClone(s0());
    const p = s.people.find((x) => x.email === params.email) ?? notFound("person");
    if (!p.absences.some((a) => a.id === params.id)) notFound("absence");
    p.absences = p.absences.filter((a) => a.id !== params.id);
    plannerStore.set(s);
    return reply(204);
  });

  api.get("/views", () => ({ views: s0().views.filter((v) => v.owner === actor()).map(({ owner: _o, ...v }) => v) }));
  api.post("/views", ({ body }) => {
    const s = structuredClone(s0());
    const b = asBody(body);
    const title = text(b, "title", { required: true, max: 80 })!;
    const query = text(b, "query", { max: 2000 }) ?? "";
    const mine = s.views.filter((v) => v.owner === actor());
    if (mine.some((v) => v.title.toLowerCase() === title.toLowerCase())) bad("you already have a view with that name");
    if (mine.length >= 30) bad("at most 30 saved views");
    const id = mockId("v");
    const v = { id, title, query, shared: b.shared === true, created_at: nowIso(), owner: actor() };
    s.views.push(v);
    plannerStore.set(s);
    const { owner: _o, ...out } = v;
    return reply(201, { ...out });
  });
  api.delete("/views/{id}", ({ params }) => {
    const s = structuredClone(s0());
    if (!s.views.some((v) => v.id === params.id && v.owner === actor())) notFound("view");
    s.views = s.views.filter((v) => v.id !== params.id);
    plannerStore.set(s);
    return reply(204);
  });

  api.get("/notifications", () => {
    const mine = s0().notifications.filter((n) => n.to === actor()).map(({ to: _t, ...n }) => n);
    return { notifications: mine.slice(0, 100), unread: mine.filter((n) => !n.read).length };
  });
  api.post("/notifications/read", ({ body }) => {
    const s = structuredClone(s0());
    const b = body === undefined ? {} : asBody(body);
    const ids = Array.isArray(b.ids) ? (b.ids as string[]) : null;
    for (const n of s.notifications) if (n.to === actor() && (!ids || ids.includes(n.id))) n.read = true;
    plannerStore.set(s);
    return reply(204);
  });
}
