import { addDays, isDay, parseDay, type Day } from "./dates";
import type { Priority, TaskKind } from "./domain";
import { handleOf } from "./mentions";

export type QuickAdd = { title: string; due: Day | null; assignees: string[]; priority: Priority | null; kind: TaskKind | null; stations: string[] };

const PRIORITY: Record<string, Priority> = { urgent: "urgent", high: "high", normal: "normal", low: "low", "1": "urgent", "2": "high", "3": "normal", "4": "low", mendesak: "urgent", tinggi: "high", rendah: "low" };
const KIND: Record<string, TaskKind> = {
  task: "task", survey: "field_survey", field: "field_survey", maintenance: "maintenance", maint: "maintenance", inspection: "inspection", inspect: "inspection", install: "installation", installation: "installation",
  repair: "repair", fix: "repair", data: "data_processing", processing: "data_processing", admin: "admin", survei: "field_survey", pemeliharaan: "maintenance", inspeksi: "inspection", perbaikan: "repair", instalasi: "installation",
};
const WEEKDAYS: Record<string, number> = { sun: 0, sunday: 0, minggu: 0, mon: 1, monday: 1, senin: 1, tue: 2, tuesday: 2, selasa: 2, wed: 3, wednesday: 3, rabu: 3, thu: 4, thursday: 4, kamis: 4, fri: 5, friday: 5, jumat: 5, sat: 6, saturday: 6, sabtu: 6 };

/**
 * Reads a one-line task: "Replace battery ST03 tomorrow @bima !high #repair". Dates (today, tomorrow, a weekday,
 * "in 3 days", "next week", 2026-12-24, 24/12), @people, !priority and #kind are taken out of the title; station codes
 * stay in it and are also linked.
 */
export function parseQuickAdd(input: string, ctx: { today: Day; people: { email: string; display_name: string }[]; me: string; stations: string[] }): QuickAdd {
  let s = ` ${input} `;
  const out: QuickAdd = { title: "", due: null, assignees: [], priority: null, kind: null, stations: [] };
  const take = (re: RegExp, fn: (m: RegExpMatchArray) => boolean) => {
    s = s.replace(re, (...args) => (fn(args as unknown as RegExpMatchArray) ? " " : args[0]));
  };

  take(/\s@([\w.+-]+)(?=\s)/g, (m) => {
    const w = m[1]!.toLowerCase();
    const p = w === "me" || w === "saya" ? ctx.people.find((x) => x.email === ctx.me) ?? { email: ctx.me } : ctx.people.find((x) => handleOf(x.email) === w) ?? ctx.people.find((x) => handleOf(x.email).startsWith(w) || x.display_name.toLowerCase().split(/\s+/).some((n) => n === w));
    if (!p) return false;
    if (!out.assignees.includes(p.email)) out.assignees.push(p.email);
    return true;
  });
  take(/\s!(\w+)(?=\s)/g, (m) => {
    const p = PRIORITY[m[1]!.toLowerCase()];
    if (!p) return false;
    out.priority = p;
    return true;
  });
  take(/\s#(\w+)(?=\s)/g, (m) => {
    const k = KIND[m[1]!.toLowerCase()];
    if (!k) return false;
    out.kind = k;
    return true;
  });

  const setDue = (d: Day) => {
    out.due = d;
    return true;
  };
  const t = ctx.today;
  take(/\s(?:due\s+|by\s+|on\s+)?(\d{4}-\d{2}-\d{2})(?=\s)/gi, (m) => isDay(m[1]) && setDue(m[1]!));
  take(/\s(?:due\s+|by\s+)?(\d{1,2})\/(\d{1,2})(?=\s)/g, (m) => {
    const y = Number(t.slice(0, 4));
    let d = `${y}-${m[2]!.padStart(2, "0")}-${m[1]!.padStart(2, "0")}`;
    if (!isDay(d)) return false;
    if (d < t) d = `${y + 1}${d.slice(4)}`;
    return setDue(d);
  });
  take(/\s(?:in|dalam)\s+(\d{1,3})\s+(days?|weeks?|hari|minggu)(?=\s)/gi, (m) => setDue(addDays(t, Number(m[1]) * (/^(w|minggu)/i.test(m[2]!) ? 7 : 1))));
  take(/\s(today|hari ini)(?=\s)/gi, () => setDue(t));
  take(/\s(tomorrow|besok)(?=\s)/gi, () => setDue(addDays(t, 1)));
  take(/\s(lusa)(?=\s)/gi, () => setDue(addDays(t, 2)));
  take(/\s(next week|minggu depan)(?=\s)/gi, () => {
    const dow = (parseDay(t).getDay() + 6) % 7;
    return setDue(addDays(t, 7 - dow));
  });
  take(/\s(?:on\s+|next\s+)?(sun(?:day)?|mon(?:day)?|tue(?:sday)?|wed(?:nesday)?|thu(?:rsday)?|fri(?:day)?|sat(?:urday)?|senin|selasa|rabu|kamis|jumat|sabtu)(?=\s)/gi, (m) => {
    const want = WEEKDAYS[m[1]!.toLowerCase()];
    if (want === undefined) return false;
    const dow = parseDay(t).getDay();
    return setDue(addDays(t, ((want - dow + 7) % 7) || 7));
  });

  const known = new Map(ctx.stations.map((st) => [st.toLowerCase(), st]));
  for (const m of s.matchAll(/\b([A-Za-z]{2,4}\d{2,3})\b/g)) {
    const st = known.get(m[1]!.toLowerCase());
    if (st && !out.stations.includes(st)) out.stations.push(st);
  }
  out.title = s.replace(/\s+/g, " ").trim();
  return out;
}
