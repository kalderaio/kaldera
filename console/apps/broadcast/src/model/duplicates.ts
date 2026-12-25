import type { Contact, Duplicate } from "../api/schemas";
import { normalisePhone } from "./address";

const TITLES = /\b(bapak|bpk|ibu|bu|pak|dr|drs|ir|hj|h|s\.?t|s\.?pd|m\.?si|mr|mrs|ms)\b\.?/g;

export function nameKey(name: string): string {
  return name.toLowerCase().replace(TITLES, " ").replace(/[^\p{L}\s]/gu, " ").replace(/\s+/g, " ").trim();
}

function editDistance(a: string, b: string): number {
  const d = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = d[0]!;
    d[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = d[j]!;
      d[j] = Math.min(d[j]! + 1, d[j - 1]! + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return d[b.length]!;
}

export const phonesOf = (c: Pick<Contact, "phones" | "whatsapp">) =>
  [...c.phones.map((p) => p.number), c.whatsapp].map((p) => normalisePhone(p ?? "")).filter((p): p is string => !!p);
export const emailsOf = (c: Pick<Contact, "emails">) => c.emails.map((e) => e.address.trim().toLowerCase()).filter(Boolean);

export const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);

/**
 * Contacts that are probably the same person: a shared email or phone number, or nearly the same name in the same
 * organisation. Pairs someone marked as different people are left out.
 */
export function findDuplicates(contacts: Contact[], dismissed: Set<string> = new Set()): Duplicate[] {
  const reasons = new Map<string, Set<Duplicate["reasons"][number]>>();
  const add = (a: string, b: string, r: Duplicate["reasons"][number]) => {
    if (a === b) return;
    const k = pairKey(a, b);
    if (dismissed.has(k)) return;
    const set = reasons.get(k) ?? new Set();
    set.add(r);
    reasons.set(k, set);
  };
  const index = (keyOf: (c: Contact) => string[], r: Duplicate["reasons"][number]) => {
    const seen = new Map<string, string[]>();
    for (const c of contacts) for (const k of new Set(keyOf(c))) seen.set(k, [...(seen.get(k) ?? []), c.id]);
    for (const ids of seen.values()) for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) add(ids[i]!, ids[j]!, r);
  };
  index(emailsOf, "same_email");
  index(phonesOf, "same_phone");
  for (let i = 0; i < contacts.length; i++) {
    for (let j = i + 1; j < contacts.length; j++) {
      const a = contacts[i]!;
      const b = contacts[j]!;
      const ka = nameKey(a.display_name);
      const kb = nameKey(b.display_name);
      if (!ka || !kb) continue;
      const near = ka === kb || (Math.min(ka.length, kb.length) >= 6 && editDistance(ka, kb) <= 1);
      if (near && (ka === kb || a.organisation_id === b.organisation_id)) add(a.id, b.id, "similar_name");
    }
  }
  // Join pairs into clusters, so three records of one person are one suggestion.
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    const p = parent.get(x) ?? x;
    if (p === x) return x;
    const r = find(p);
    parent.set(x, r);
    return r;
  };
  for (const k of reasons.keys()) {
    const [a, b] = k.split("|") as [string, string];
    parent.set(find(a), find(b));
  }
  const clusters = new Map<string, { ids: Set<string>; reasons: Set<Duplicate["reasons"][number]> }>();
  for (const [k, rs] of reasons) {
    const [a, b] = k.split("|") as [string, string];
    const root = find(a);
    const c = clusters.get(root) ?? { ids: new Set(), reasons: new Set() };
    c.ids.add(a);
    c.ids.add(b);
    rs.forEach((r) => c.reasons.add(r));
    clusters.set(root, c);
  }
  const order = new Map(contacts.map((c, i) => [c.id, i]));
  return [...clusters.values()]
    .map((c) => ({ contacts: [...c.ids].sort((x, y) => order.get(x)! - order.get(y)!), reasons: [...c.reasons].sort() }))
    .sort((x, y) => order.get(x.contacts[0]!)! - order.get(y.contacts[0]!)!);
}
