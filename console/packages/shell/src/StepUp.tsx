import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  announceSessionExpired,
  ApiError,
  ErrorLine,
  MethodArt,
  mfaChallenge,
  mfaErrorText,
  mfaMessages,
  mfaVerify,
  SecondFactorForm,
  setStepUpHandler,
  useSession,
  type MfaChallenge,
} from "@openkaldera/sdk";
import { useT } from "@openkaldera/i18n";
import { Dialog, Loading } from "@openkaldera/ui";

/**
 * Any request refused with "mfa_required" opens this dialog. Confirming a factor replaces the session's token with
 * one carrying a fresh auth_time, and the request is sent again; closing it leaves the request refused.
 */
export function StepUpHost() {
  const [pending, setPending] = useState<((ok: boolean) => void) | null>(null);
  const open = useRef<((ok: boolean) => void) | null>(null);
  useEffect(() => {
    setStepUpHandler(
      () =>
        new Promise<boolean>((resolve) => {
          open.current = resolve;
          setPending(() => resolve);
        }),
    );
    return () => {
      setStepUpHandler(null);
      open.current?.(false);
    };
  }, []);
  if (!pending) return null;
  const finish = (ok: boolean) => {
    pending(ok);
    open.current = null;
    setPending(null);
  };
  // Inside a section, the dialog's header is not taken for the page's banner.
  return (
    <section>
      <StepUpDialog onDone={finish} />
    </section>
  );
}

function StepUpDialog({ onDone }: { onDone: (ok: boolean) => void }) {
  const t = useT(mfaMessages);
  const { signIn } = useSession();
  const qc = useQueryClient();
  const [challenge, setChallenge] = useState<MfaChallenge | null>(null);
  const [error, setError] = useState<string | null>(null);
  const closed = useRef(false);

  useEffect(() => {
    let live = true;
    mfaChallenge().then(
      (c) => live && setChallenge(c),
      (e: unknown) => {
        if (!live) return;
        if (e instanceof ApiError && e.status === 401) {
          onDone(false);
          announceSessionExpired();
          return;
        }
        setError(mfaErrorText(e));
      },
    );
    return () => {
      live = false;
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const close = (ok: boolean) => {
    if (closed.current) return;
    closed.current = true;
    onDone(ok);
  };
  const methods = challenge?.methods ?? [];
  return (
    <Dialog open size="sm" title={t("stepUpTitle")} description={t("stepUpIntro")} onClose={() => close(false)}>
      <div className="flex flex-col gap-4">
        <div className="flex items-center gap-3" aria-hidden>
          <MethodArt kind="passkey" size={32} />
          <MethodArt kind="app" size={32} />
        </div>
        {error ? (
          <ErrorLine>{error}</ErrorLine>
        ) : !challenge ? (
          <Loading />
        ) : methods.length === 0 ? (
          <p className="text-sm text-fg-muted">{t("stepUpUnavailable")}</p>
        ) : (
          <SecondFactorForm
            methods={methods}
            passkey={challenge.webauthn !== null}
            onVerify={async (v) => {
              try {
                const grant = await mfaVerify(v);
                signIn(grant.token);
                qc.invalidateQueries({ queryKey: ["iam", "me", "mfa"] });
                close(true);
              } catch (e) {
                if (e instanceof ApiError && e.status === 401 && e.code !== "mfa_invalid") {
                  close(false);
                  announceSessionExpired();
                }
                throw e;
              }
            }}
          />
        )}
      </div>
    </Dialog>
  );
}
