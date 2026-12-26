import { useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { useT } from "@openkaldera/i18n";
import { Button, Field, PasswordInput } from "@openkaldera/ui";
import { ApiError, apiFetch } from "./api";
import { ErrorLine, useMfaAction } from "./MfaParts";
import { passwordMessages } from "./passwordMessages";
import { loginResponseSchema } from "./schemas";

const temporaryPasswordSchema = z.object({ password: z.string().min(1), expires_at: z.string() });
export type TemporaryPassword = z.infer<typeof temporaryPasswordSchema>;

/** Gives a person a temporary password, shown only in this answer, and ends their sessions. */
export function useResetUserPassword(email: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => apiFetch(`/api/iam/v1/users/${encodeURIComponent(email)}/password/reset`, temporaryPasswordSchema, { method: "POST" }),
    gcTime: 0,
    onSettled: () => qc.invalidateQueries({ queryKey: ["iam"] }),
  });
}

/** Sets one's own password in place of a temporary one; the sign-in goes on with the answer. */
export function replaceTemporaryPassword(ticket: string, password: string) {
  return apiFetch("/api/iam/v1/auth/password", loginResponseSchema, { method: "POST", body: JSON.stringify({ ticket, password }) });
}

/** Changes one's own password; the other sessions end. */
export function changeMyPassword(current: string, password: string) {
  return apiFetch("/api/iam/v1/me/password", z.unknown(), { method: "PUT", body: JSON.stringify({ current_password: current, password }) });
}

/** What is wrong with a new password, before it is sent. IAM hashes at most 72 bytes. */
export function passwordProblem(password: string): "errShort" | "errLong" | null {
  if (password.length < 12) return "errShort";
  return new TextEncoder().encode(password).length > 72 ? "errLong" : null;
}

/** A new password typed twice, after the current one when `askCurrent`. It empties itself once saved. */
export function NewPasswordForm({ askCurrent, submitLabel, onSubmit }: { askCurrent?: boolean; submitLabel: string; onSubmit: (password: string, current: string) => Promise<void> }) {
  const t = useT(passwordMessages);
  const a = useMfaAction();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [repeat, setRepeat] = useState("");
  const [errors, setErrors] = useState<{ current?: string; next?: string; repeat?: string }>({});
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const problem = passwordProblem(next);
    const found = problem ? { next: t(problem) } : askCurrent && next === current ? { next: t("errSame") } : next !== repeat ? { repeat: t("errRepeat") } : {};
    setErrors(found);
    a.setError(null);
    if (Object.keys(found).length > 0) return;
    void a.run("save", async () => {
      try {
        await onSubmit(next, current);
      } catch (err) {
        if (!(err instanceof ApiError && err.code === "wrong_password")) throw err;
        setErrors({ current: t("errCurrent") });
        return;
      }
      setCurrent("");
      setNext("");
      setRepeat("");
    });
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      {askCurrent && (
        <Field label={t("current")} error={errors.current}>
          <PasswordInput autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} aria-invalid={errors.current ? true : undefined} required />
        </Field>
      )}
      <Field label={t("next")} hint={t("nextHint")} error={errors.next}>
        <PasswordInput autoComplete="new-password" value={next} onChange={(e) => setNext(e.target.value)} aria-invalid={errors.next ? true : undefined} required />
      </Field>
      <Field label={t("repeat")} error={errors.repeat}>
        <PasswordInput autoComplete="new-password" value={repeat} onChange={(e) => setRepeat(e.target.value)} aria-invalid={errors.repeat ? true : undefined} required />
      </Field>
      {a.error && <ErrorLine>{a.error}</ErrorLine>}
      <Button type="submit" variant="primary" className="self-start" loading={a.busy !== null}>
        {submitLabel}
      </Button>
    </form>
  );
}
