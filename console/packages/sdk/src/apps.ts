import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { apiFetch } from "./api";

const APPS = "/api/iam/v1/apps";

const str = () => z.string().nullish().transform((v) => v ?? "");

/** An app as IAM serves it: a first-party one compiled in, or an external one registered at runtime. */
export const iamAppSchema = z.object({
  id: z.string(),
  name: str(),
  kind: z.enum(["first_party", "external"]),
  enabled: z.boolean(),
  permissions: z.array(z.string()).nullish().transform((v) => v ?? []),
  manifest: z.record(z.string(), z.unknown()).nullish(),
  version: str(),
  registered_by: str(),
  registered_at: z.string().nullish(),
  approved_by: str(),
  approved_at: z.string().nullish(),
  updated_at: z.string().nullish(),
});
export type IamApp = z.infer<typeof iamAppSchema>;

const appsKey = ["iam", "apps", "external"] as const;

/** The external apps registered in IAM, enabled or not. */
export function useExternalApps(enabled = true) {
  return useQuery({
    queryKey: appsKey,
    queryFn: async () => (await apiFetch(`${APPS}?kind=external`, z.object({ apps: z.array(iamAppSchema).nullish().transform((v) => v ?? []) }))).apps,
    enabled,
  });
}

function useAppMutation<I>(fn: (input: I) => Promise<unknown>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: appsKey });
      qc.invalidateQueries({ queryKey: ["iam", "audit"] });
    },
  });
}

/** Registers an external app: the manifest as its publisher wrote it, and exactly the permissions it declares. */
export function useRegisterApp() {
  return useAppMutation((input: { manifest: unknown; approved_permissions: string[] }) =>
    apiFetch(APPS, iamAppSchema, { method: "POST", body: JSON.stringify(input) }),
  );
}

/** Registers a new version of an external app, approving its permissions again. */
export function useUpdateApp() {
  return useAppMutation(({ id, ...input }: { id: string; manifest: unknown; approved_permissions: string[] }) =>
    apiFetch(`${APPS}/${encodeURIComponent(id)}`, iamAppSchema, { method: "PUT", body: JSON.stringify(input) }),
  );
}

/** Enables or disables an external app; disabling stops new tokens for it at once. */
export function useSetAppEnabled() {
  return useAppMutation(({ id, enabled }: { id: string; enabled: boolean }) =>
    apiFetch(`${APPS}/${encodeURIComponent(id)}/${enabled ? "enable" : "disable"}`, iamAppSchema, { method: "POST" }),
  );
}

/** Removes an external app's registration and every grant on it. */
export function useRemoveApp() {
  return useAppMutation((id: string) => apiFetch(`${APPS}/${encodeURIComponent(id)}`, z.unknown(), { method: "DELETE" }));
}
