import { PERMISSION_INFO } from "@openkaldera/app-sdk";

/** The parts of an external app's manifest the review shows. IAM checks the whole manifest when it is submitted. */
export type ManifestDraft = {
  id: string;
  name: string;
  version: string;
  publisher: string;
  description: string;
  entry: string;
  permissions: string[];
  /** The manifest as pasted, sent to IAM unchanged. */
  raw: Record<string, unknown>;
};

export type ManifestRead = { ok: true; manifest: ManifestDraft } | { ok: false; problem: "empty" | "json" | "shape" };

const text = (v: unknown) => (typeof v === "string" ? v : "");

/** Reads a pasted or uploaded manifest far enough to review it. */
export function readManifest(source: string): ManifestRead {
  if (!source.trim()) return { ok: false, problem: "empty" };
  let raw: unknown;
  try {
    raw = JSON.parse(source);
  } catch {
    return { ok: false, problem: "json" };
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return { ok: false, problem: "shape" };
  const m = raw as Record<string, unknown>;
  const perms = m.permissions;
  if (!text(m.id) || !text(m.version) || !Array.isArray(perms) || perms.some((p) => typeof p !== "string")) return { ok: false, problem: "shape" };
  return {
    ok: true,
    manifest: {
      id: text(m.id),
      name: text(m.name) || text(m.id),
      version: text(m.version),
      publisher: text(m.publisher),
      description: text(m.description),
      entry: text(m.entry),
      permissions: perms as string[],
      raw: m,
    },
  };
}

/** A declared permission: unknown ones and those reserved for first-party apps cannot be approved. */
export type ReviewedPermission = { name: string; known: boolean; delegable: boolean };

export function reviewPermissions(names: readonly string[]): ReviewedPermission[] {
  return [...new Set(names)]
    .map((name) => {
      const info = PERMISSION_INFO[name];
      return { name, known: !!info, delegable: info?.delegable ?? false };
    })
    .sort((a, b) => Number(a.known && a.delegable) - Number(b.known && b.delegable) || a.name.localeCompare(b.name));
}

export const approvable = (rs: readonly ReviewedPermission[]) => rs.every((r) => r.known && r.delegable);

/** What a new version asks for beyond, and no longer asks for from, the permissions approved before. */
export function permissionDiff(before: readonly string[], after: readonly string[]): { added: string[]; removed: string[] } {
  const b = new Set(before);
  const a = new Set(after);
  return { added: [...a].filter((p) => !b.has(p)).sort(), removed: [...b].filter((p) => !a.has(p)).sort() };
}
