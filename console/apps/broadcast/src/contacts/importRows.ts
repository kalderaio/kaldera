import type { Contact, Language } from "../api/schemas";
import type { ImportRequest } from "../api/hooks";
import { isEmail, isTelegram, normalisePhone } from "../model/address";
import type { ImportField } from "../model/csv";
import { emailsOf, phonesOf } from "../model/duplicates";

export type RowCheck = { row: number; input: ImportRequest["contacts"][number]; problem: "name" | "phone" | "email" | "telegram" | null; duplicateOf: Contact | null; repeatOf: number | null };

const lang = (v: string): Language => (/^(en|eng|english|inggris)/i.test(v.trim()) ? "en" : "id");

/** Turns mapped CSV rows into contacts, flagging invalid values and records that already exist (here or earlier in the file). */
export function checkRows(rows: string[][], mapping: (ImportField | "")[], existing: Contact[]): RowCheck[] {
  const seenPhone = new Map<string, number>();
  const seenEmail = new Map<string, number>();
  return rows.map((cells, i) => {
    const get = (f: ImportField) => {
      const idx = mapping.indexOf(f);
      return idx >= 0 ? (cells[idx] ?? "").trim() : "";
    };
    const row = i + 2;
    const phonesRaw = [get("phone"), get("phone_2")].filter(Boolean);
    const emailsRaw = [get("email"), get("email_2")].filter(Boolean);
    let problem: RowCheck["problem"] = null;
    if (!get("display_name")) problem = "name";
    const phones = phonesRaw.map((p) => normalisePhone(p));
    if (!problem && phones.some((p) => !p)) problem = "phone";
    const wa = get("whatsapp");
    if (!problem && wa && !normalisePhone(wa)) problem = "phone";
    if (!problem && emailsRaw.some((e) => !isEmail(e))) problem = "email";
    const tg = get("telegram");
    if (!problem && tg && !isTelegram(tg)) problem = "telegram";
    const input: RowCheck["input"] = {
      row,
      display_name: get("display_name"),
      organisation_name: get("organisation"),
      role: get("role"),
      region: get("region"),
      language: lang(get("language")),
      phones: phones.map((n, k) => ({ label: k === 0 ? ("mobile" as const) : ("work" as const), number: n ?? phonesRaw[k]! })),
      emails: emailsRaw.map((a, k) => ({ label: k === 0 ? ("work" as const) : ("other" as const), address: a.toLowerCase() })),
      whatsapp: wa ? (normalisePhone(wa) ?? wa) : "",
      telegram: tg,
      notes: get("notes"),
      group_names: get("groups")
        .split(/[;|]/)
        .map((g) => g.trim())
        .filter(Boolean),
    };
    const myPhones = phonesOf(input);
    const myEmails = emailsOf(input);
    const duplicateOf = existing.find((c) => phonesOf(c).some((p) => myPhones.includes(p)) || emailsOf(c).some((e) => myEmails.includes(e))) ?? null;
    let repeatOf: number | null = null;
    for (const p of myPhones) repeatOf ??= seenPhone.get(p) ?? null;
    for (const e of myEmails) repeatOf ??= seenEmail.get(e) ?? null;
    for (const p of myPhones) if (!seenPhone.has(p)) seenPhone.set(p, row);
    for (const e of myEmails) if (!seenEmail.has(e)) seenEmail.set(e, row);
    return { row, input, problem, duplicateOf, repeatOf };
  });
}

export const SAMPLE_CSV =
  "name,organisation,role,region,language,phone,email,whatsapp,groups\r\n" +
  "Wulan Pertiwi,Village 1 Office,Hamlet head,Village 1,id,+62 812-0000-2001,wulan.pertiwi@village1.example.org,+62 812-0000-2001,Village heads\r\n" +
  "Tomas Weber,Sample Volcano Observatory,Visiting researcher,Town 1,en,+62 812-0000-2002,tomas.weber@observatory.example.org,,Observatory staff\r\n";
