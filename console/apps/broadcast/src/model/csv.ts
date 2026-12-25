/** RFC 4180 CSV, reading commas, semicolons or tabs (whichever the header line uses most) and quoted fields. */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^﻿/, "");
  const firstLine = src.split(/\r?\n/, 1)[0] ?? "";
  const delim = [",", ";", "\t"].map((d) => ({ d, n: firstLine.split(d).length })).sort((a, b) => b.n - a.n)[0]!.d;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"' && field === "") quoted = true;
    else if (ch === delim) {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += ch;
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

const cell = (v: string) => (/[",;\n\r]/.test(v) || /^\s|\s$/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

export function toCsv(rows: (string | number)[][]): string {
  return rows.map((r) => r.map((v) => cell(String(v))).join(",")).join("\r\n") + "\r\n";
}

/** Saves text as a file in the browser. */
export function download(filename: string, text: string, type = "text/csv;charset=utf-8") {
  const url = URL.createObjectURL(new Blob(["﻿" + text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const IMPORT_FIELDS = ["display_name", "organisation", "role", "region", "language", "phone", "phone_2", "email", "email_2", "whatsapp", "telegram", "groups", "notes"] as const;
export type ImportField = (typeof IMPORT_FIELDS)[number];

const SYNONYMS: Record<ImportField, string[]> = {
  display_name: ["name", "full name", "nama", "nama lengkap", "contact"],
  organisation: ["organisation", "organization", "org", "company", "agency", "organisasi", "instansi", "lembaga"],
  role: ["role", "title", "job title", "position", "jabatan", "peran"],
  region: ["region", "area", "district", "village", "wilayah", "daerah", "desa", "kecamatan"],
  language: ["language", "lang", "bahasa"],
  phone: ["phone", "mobile", "phone number", "telephone", "telepon", "hp", "no hp", "nomor hp", "ponsel"],
  phone_2: ["phone 2", "other phone", "work phone", "telepon 2", "telepon kantor"],
  email: ["email", "e-mail", "email address", "surel"],
  email_2: ["email 2", "other email", "email lain"],
  whatsapp: ["whatsapp", "wa", "no wa", "nomor wa"],
  telegram: ["telegram", "tg", "telegram username"],
  groups: ["groups", "labels", "label", "group", "grup", "kelompok"],
  notes: ["notes", "note", "comment", "catatan", "keterangan"],
};

const norm = (s: string) => s.trim().toLowerCase().replace(/[_\-.]+/g, " ").replace(/\s+/g, " ");

/** The field each column most likely holds, by its header in English or Bahasa Indonesia; "" to ignore it. */
export function guessMapping(headers: string[]): (ImportField | "")[] {
  const used = new Set<ImportField>();
  return headers.map((h) => {
    const n = norm(h);
    const hit = IMPORT_FIELDS.find((f) => !used.has(f) && (norm(f) === n || SYNONYMS[f].includes(n)));
    if (hit) used.add(hit);
    return hit ?? "";
  });
}
