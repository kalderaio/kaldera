/**
 * Second factors for people: passkeys, an authenticator app (TOTP) and recovery codes. During sign-in the calls
 * carry the ticket the password step returned; afterwards they use the session's token.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { ApiError, apiFetch } from "./api";
import { authGrantSchema } from "./schemas";
import { createPasskey, getPasskeyAssertion } from "./webauthn";

const IAM = "/api/iam/v1";
const optionsJson = z.record(z.string(), z.unknown());
const list = <T extends z.ZodType>(s: T) => z.array(s).nullish().transform((v) => (v ?? []) as z.infer<T>[]);

export type MfaMethod = "webauthn" | "totp" | "recovery";

export const mfaChallengeSchema = z.object({
  challenge_id: z.string(),
  methods: list(z.string()),
  webauthn: z.object({ publicKey: optionsJson }).nullish().transform((v) => v ?? null),
});
export type MfaChallenge = z.infer<typeof mfaChallengeSchema>;

export const passkeySchema = z.object({
  id: z.string(),
  name: z.string().nullish().transform((v) => v ?? ""),
  created_at: z.string(),
  last_used_at: z.string().nullish().transform((v) => v ?? null),
  synced: z.boolean().nullish().transform((v) => v ?? false),
});
export type Passkey = z.infer<typeof passkeySchema>;

export const myMfaSchema = z.object({
  enrolled: z.boolean(),
  required: z.boolean(),
  policy: z.string().nullish().transform((v) => (v === "required" ? "required" : "optional")),
  recent: z.boolean().nullish().transform((v) => v ?? false),
  passkeys_available: z.boolean().nullish().transform((v) => v ?? false),
  passkeys: list(passkeySchema),
  totp: z.object({ created_at: z.string(), last_used_at: z.string().nullish().transform((v) => v ?? null) }).nullish().transform((v) => v ?? null),
  recovery_codes_remaining: z.number().nullish().transform((v) => v ?? 0),
});
export type MyMfa = z.infer<typeof myMfaSchema>;

export const passkeyOptionsSchema = z.object({ challenge_id: z.string(), options: z.object({ publicKey: optionsJson }) });
export const totpOptionsSchema = z.object({ challenge_id: z.string(), secret: z.string(), uri: z.string() });
export type TotpOptions = z.infer<typeof totpOptionsSchema>;

/** After enrolling: recovery codes on the first factor only (shown once), and a session when enrolling at sign-in. */
export const enrolResultSchema = z.object({
  passkey: passkeySchema.nullish(),
  recovery_codes: list(z.string()),
  grant: authGrantSchema.nullish().transform((v) => v ?? null),
});
export type EnrolResult = z.infer<typeof enrolResultSchema>;

export const recoveryCodesSchema = z.object({ recovery_codes: list(z.string()) });

const post = <T>(path: string, schema: z.ZodType<T>, body: object) => apiFetch(`${IAM}${path}`, schema, { method: "POST", body: JSON.stringify(body) });
const withTicket = (ticket?: string) => (ticket ? { ticket } : {});

export function mfaChallenge(ticket?: string) {
  return post("/auth/mfa/challenge", mfaChallengeSchema, withTicket(ticket));
}

export type VerifyInput = { method: "webauthn" } | { method: "totp" | "recovery"; code: string };

/** Confirms a second factor: a new session with a ticket (sign-in), else a fresh auth_time for the current one. */
export async function mfaVerify(input: VerifyInput, ticket?: string) {
  if (input.method === "webauthn") {
    const ch = await mfaChallenge(ticket);
    if (!ch.webauthn) throw new ApiError(400, "no passkey", "no_passkey");
    const credential = await getPasskeyAssertion(ch.webauthn.publicKey);
    return post("/auth/mfa/verify", authGrantSchema, { ...withTicket(ticket), method: "webauthn", challenge_id: ch.challenge_id, credential });
  }
  return post("/auth/mfa/verify", authGrantSchema, { ...withTicket(ticket), method: input.method, code: input.code.trim() });
}

/** Creates a passkey in the browser and registers it under `name`. */
export async function enrolPasskey(name: string, ticket?: string): Promise<EnrolResult> {
  const opts = await post("/me/mfa/passkeys/options", passkeyOptionsSchema, withTicket(ticket));
  const credential = await createPasskey(opts.options.publicKey);
  return post("/me/mfa/passkeys", enrolResultSchema, { ...withTicket(ticket), challenge_id: opts.challenge_id, name, credential });
}

export function totpOptions(ticket?: string) {
  return post("/me/mfa/totp/options", totpOptionsSchema, withTicket(ticket));
}

export function enrolTotp(challengeId: string, code: string, ticket?: string): Promise<EnrolResult> {
  return post("/me/mfa/totp", enrolResultSchema, { ...withTicket(ticket), challenge_id: challengeId, code: code.trim() });
}

/** Only the digits of a typed six-digit code, so "123 456" works. */
export const totpDigits = (code: string) => code.replace(/\D/g, "").slice(0, 6);

const MINE = ["iam", "me", "mfa"] as const;

export function useMyMfa(enabled = true) {
  return useQuery({ queryKey: MINE, queryFn: () => apiFetch(`${IAM}/me/mfa`, myMfaSchema), enabled, staleTime: 10_000 });
}

function useMfaWrite<I, O>(fn: (input: I) => Promise<O>) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSettled: () => {
      qc.invalidateQueries({ queryKey: MINE });
      qc.invalidateQueries({ queryKey: ["iam", "audit"] });
    },
  });
}

export const useEnrolPasskey = () => useMfaWrite((name: string) => enrolPasskey(name));
export const useRemovePasskey = () => useMfaWrite((id: string) => apiFetch(`${IAM}/me/mfa/passkeys/${encodeURIComponent(id)}`, z.unknown(), { method: "DELETE" }));
export const useTotpOptions = () => useMfaWrite(() => totpOptions());
export const useEnrolTotp = () => useMfaWrite((v: { challengeId: string; code: string }) => enrolTotp(v.challengeId, v.code));
export const useRemoveTotp = () => useMfaWrite(() => apiFetch(`${IAM}/me/mfa/totp`, z.unknown(), { method: "DELETE" }));
export const useRegenerateRecoveryCodes = () => useMfaWrite(async () => (await post("/me/mfa/recovery-codes", recoveryCodesSchema, {})).recovery_codes);

/** Removes every second factor of a person, so they enrol again at their next sign-in. Audited as mfa.reset. */
export function useResetUserMfa() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (email: string) => apiFetch(`${IAM}/users/${encodeURIComponent(email)}/mfa`, z.unknown(), { method: "DELETE" }),
    onSettled: () => {
      qc.invalidateQueries({ queryKey: ["iam", "users"] });
      qc.invalidateQueries({ queryKey: ["iam", "audit"] });
    },
  });
}
