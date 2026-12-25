import { z } from "zod";
import { PERMISSIONS } from "./permissions_gen";
import { CATEGORY_IDS, type AppCategory } from "./types";

/**
 * The manifest of a third-party app installed at runtime. The shell fetches it from a URL, validates it, and
 * runs the app's entry document in a sandboxed iframe. The manifest is data from outside: nothing in it is
 * trusted until it passes this schema.
 */
export const APP_ID_PATTERN = /^[a-z][a-z0-9-]{1,39}$/;

/**
 * The permissions an app declares, <service>.<resource>.<verb> from the platform's permission table. A token
 * exchanged for the app passes a check only when the person holds the permission and the app declared it.
 */
export const permissionsSchema = z
  .array(z.string().refine((p) => PERMISSIONS.has(p), "not a platform permission"))
  .max(100)
  .refine((ps) => new Set(ps).size === ps.length, "a permission is listed twice");

const categorySchema = z.enum(CATEGORY_IDS as [AppCategory, ...AppCategory[]]);

export const appManifestSchema = z.object({
  manifestVersion: z.literal(1),
  id: z.string().regex(APP_ID_PATTERN, "id must be 2-40 lowercase letters, digits or hyphens, starting with a letter"),
  name: z.string().trim().min(1).max(60),
  description: z.string().max(300).default(""),
  version: z.string().regex(/^\d+\.\d+\.\d+([-+][0-9A-Za-z.-]+)?$/, "version must be semantic (1.2.3)"),
  publisher: z.string().max(80).optional(),
  category: categorySchema,
  layer: categorySchema.optional(),
  /** Entry document, absolute or relative to the manifest URL. */
  entry: z.string().min(1).max(2048),
  /** SHA-256 of the entry document, base64, in Subresource Integrity form. */
  integrity: z.string().regex(/^sha256-[A-Za-z0-9+/]{43}=$/, "integrity must be sha256-<base64 digest>"),
  permissions: permissionsSchema.default([]),
  keywords: z.array(z.string().max(30)).max(10).default([]),
});

export type AppManifest = z.infer<typeof appManifestSchema> & { manifestUrl: string };

export class ManifestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ManifestError";
  }
}

/** Origins allowed to host apps: https anywhere, or http on loopback for development. */
export function isAllowedAppUrl(url: URL, shellOrigin: string): boolean {
  if (url.origin === shellOrigin) return true;
  if (url.protocol === "https:") return true;
  return url.protocol === "http:" && (url.hostname === "localhost" || url.hostname === "127.0.0.1");
}

/** Validates manifest JSON and resolves its entry URL against the manifest URL. */
export function parseManifest(json: unknown, manifestUrl: string, shellOrigin: string): AppManifest {
  const parsed = appManifestSchema.safeParse(json);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new ManifestError(`Invalid manifest: ${issue?.path.join(".") || "root"}: ${issue?.message ?? "invalid"}`);
  }
  let entry: URL;
  try {
    entry = new URL(parsed.data.entry, manifestUrl);
  } catch {
    throw new ManifestError("Invalid manifest: entry is not a URL");
  }
  if (!isAllowedAppUrl(entry, shellOrigin)) {
    throw new ManifestError("Invalid manifest: entry must use https (or http on localhost for development)");
  }
  return { ...parsed.data, entry: entry.toString(), manifestUrl };
}

/** SHA-256 of bytes in Subresource Integrity form. */
export async function integrityOf(data: ArrayBuffer): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  let bin = "";
  for (const b of digest) bin += String.fromCharCode(b);
  return `sha256-${btoa(bin)}`;
}
