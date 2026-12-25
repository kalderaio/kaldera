/**
 * Platform settings: the observatory's names, the defaults new users see, whom to ask, and a notice for
 * everyone. Served by IAM: the whole document to any signed-in user, a public subset (names and defaults) to the
 * sign-in page, changes by administrators only, with the version they edited.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { ApiError, apiFetch } from "./api";

const str = z.string().nullish().transform((v) => v ?? "");

export const platformSettingsSchema = z.object({
  observatory: z.object({ name: str, short_name: str }).nullish().transform((v) => v ?? { name: "", short_name: "" }),
  defaults: z
    .object({ language: str, time_zone: str, theme: str })
    .nullish()
    .transform((v) => v ?? { language: "", time_zone: "", theme: "" }),
  support: z
    .object({ name: str, email: str, phone: str, url: str })
    .nullish()
    .transform((v) => v ?? { name: "", email: "", phone: "", url: "" }),
  notice: z.object({ text: str, tone: str }).nullish().transform((v) => v ?? { text: "", tone: "" }),
  /** mfa: "required" for everyone, else optional ("" or "optional"); administrators always need it. */
  security: z.object({ mfa: str }).nullish().transform((v) => v ?? { mfa: "" }),
});

export type PlatformSettings = z.infer<typeof platformSettingsSchema>;

export const settingsVersionSchema = z.object({
  settings: platformSettingsSchema,
  version: z.number(),
  updated_at: z.string().nullish(),
  updated_by: z.string().nullish().transform((v) => v ?? ""),
});

export type SettingsVersion = z.infer<typeof settingsVersionSchema>;

const publicSchema = z.object({
  settings: z.object({ observatory: platformSettingsSchema.shape.observatory, defaults: platformSettingsSchema.shape.defaults }),
  version: z.number(),
});

export type PublicSettings = z.infer<typeof publicSchema>["settings"];

/** The whole document, for a signed-in user. */
export function usePlatformSettings(enabled = true) {
  return useQuery({
    queryKey: ["iam", "settings"] as const,
    queryFn: () => apiFetch("/api/iam/v1/settings", settingsVersionSchema),
    enabled,
    staleTime: 60_000,
  });
}

/** Names and defaults, readable before sign-in. */
export function usePublicSettings() {
  return useQuery({
    queryKey: ["iam", "settings", "public"] as const,
    queryFn: async () => (await apiFetch("/api/iam/v1/settings/public", publicSchema)).settings,
    staleTime: 300_000,
    retry: false,
  });
}

/** A save refused because someone else saved first carries their version. */
export class SettingsConflict extends Error {
  constructor(readonly current: SettingsVersion) {
    super("conflict");
    this.name = "SettingsConflict";
  }
}

/** Saves the document edited at `version`; a 409 becomes a SettingsConflict with the current one. */
export function useSaveSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (input: { version: number; settings: PlatformSettings }) => {
      try {
        return await apiFetch("/api/iam/v1/settings", settingsVersionSchema, { method: "PUT", body: JSON.stringify(input) });
      } catch (e) {
        if (e instanceof ApiError && e.status === 409) {
          const body = (() => {
            try {
              return JSON.parse(e.message) as { current?: unknown };
            } catch {
              return {};
            }
          })();
          const cur = settingsVersionSchema.safeParse(body.current);
          if (cur.success) throw new SettingsConflict(cur.data);
        }
        throw e;
      }
    },
    onSuccess: (v) => {
      qc.setQueryData(["iam", "settings"], v);
      qc.invalidateQueries({ queryKey: ["iam", "settings", "public"] });
      qc.invalidateQueries({ queryKey: ["iam", "audit"] });
    },
  });
}

/** An error's text from a JSON body ({"error": "..."}), else the message. */
export function apiErrorText(e: unknown): string {
  if (!(e instanceof Error)) return String(e);
  try {
    const b = JSON.parse(e.message) as { error?: string };
    if (b.error) return b.error;
  } catch {
    /* not JSON */
  }
  return e.message;
}
