import { useEffect, useRef, useState, type Dispatch } from "react";
import {
  enrolPasskey,
  enrolTotp,
  ErrorLine,
  MethodArt,
  mfaErrorText,
  mfaMessages,
  mfaVerify,
  NewPasswordForm,
  passwordMessages,
  PasskeyNameForm,
  RecoveryCodes,
  replaceTemporaryPassword,
  SecondFactorForm,
  TotpSetup,
  totpOptions,
  webauthnSupported,
  type TotpOptions,
} from "@openkaldera/sdk";
import { useT } from "@openkaldera/i18n";
import { Button, Loading } from "@openkaldera/ui";
import { ticketGone, type SignInEvent, type SignInState } from "./signInFlow";

type Step = Extract<SignInState, { step: "newPassword" | "verify" | "enrol" | "codes" }>;

/** The step after the password: a new password for a temporary one, a second factor, or a first enrolment and its recovery codes. */
export function SecondStep({ state, dispatch }: { state: Step; dispatch: Dispatch<SignInEvent> }) {
  const t = useT(mfaMessages);
  const tp = useT(passwordMessages);
  const heading = useRef<HTMLHeadingElement>(null);
  const key = state.step === "enrol" ? `enrol:${state.method ?? ""}` : state.step;
  useEffect(() => heading.current?.focus(), [key]);

  // A gone ticket sends the person back to the password; other errors stay with the form that raised them.
  const guard = async <T,>(fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (e) {
      if (ticketGone(e)) dispatch({ type: "restart", expired: true });
      throw e;
    }
  };

  const title = state.step === "newPassword" ? tp("temporaryTitle") : state.step === "verify" ? t("verifyTitle") : state.step === "enrol" ? t("enrolTitle") : t("codesTitle");
  return (
    <div className="flex flex-col gap-4">
      <h2 ref={heading} tabIndex={-1} className="type-subheading text-fg focus:outline-none">
        {title}
      </h2>
      {state.step === "newPassword" && (
        <>
          <p className="text-sm text-fg-muted">{tp("temporaryIntro")}</p>
          <NewPasswordForm
            submitLabel={tp("temporarySubmit")}
            onSubmit={async (password) => {
              const result = await guard(() => replaceTemporaryPassword(state.ticket, password));
              dispatch({ type: "login", result });
            }}
          />
        </>
      )}
      {state.step === "verify" && (
        <>
          <p className="text-sm text-fg-muted">{t("verifyIntro")}</p>
          <SecondFactorForm
            methods={state.methods}
            passkey
            onVerify={async (v) => {
              const grant = await guard(() => mfaVerify(v, state.ticket));
              dispatch({ type: "verified", grant });
            }}
          />
        </>
      )}
      {state.step === "enrol" && <Enrol state={state} dispatch={dispatch} guard={guard} />}
      {state.step === "codes" && <RecoveryCodes codes={state.codes} onDone={() => dispatch({ type: "codesSaved" })} />}
      {state.step !== "codes" && (
        <Button variant="link" className="self-start" onClick={() => dispatch({ type: "restart" })}>
          {t("backToPassword")}
        </Button>
      )}
    </div>
  );
}

type Guard = <T>(fn: () => Promise<T>) => Promise<T>;

function Enrol({ state, dispatch, guard }: { state: Extract<SignInState, { step: "enrol" }>; dispatch: Dispatch<SignInEvent>; guard: Guard }) {
  const t = useT(mfaMessages);
  const passkeys = state.methods.includes("webauthn") && webauthnSupported();
  const app = state.methods.includes("totp");
  if (state.method === "webauthn") {
    return (
      <>
        <PasskeyNameForm
          autoFocus
          onCreate={async (name) => {
            const result = await guard(() => enrolPasskey(name, state.ticket));
            dispatch({ type: "enrolled", result });
          }}
        />
        <BackToChoice dispatch={dispatch} />
      </>
    );
  }
  if (state.method === "totp") {
    return (
      <>
        <TotpEnrol ticket={state.ticket} dispatch={dispatch} guard={guard} />
        <BackToChoice dispatch={dispatch} />
      </>
    );
  }
  return (
    <>
      <p className="text-sm text-fg-muted">{t("enrolIntro")}</p>
      <ul className="flex flex-col gap-2">
        {passkeys && (
          <li>
            <Choice kind="passkey" title={t("enrolPasskey")} hint={t("enrolPasskeyHint")} onClick={() => dispatch({ type: "choose", method: "webauthn" })} />
          </li>
        )}
        {app && (
          <li>
            <Choice kind="app" title={t("enrolApp")} hint={t("enrolAppHint")} onClick={() => dispatch({ type: "choose", method: "totp" })} />
          </li>
        )}
      </ul>
    </>
  );
}

function Choice({ kind, title, hint, onClick }: { kind: "passkey" | "app"; title: string; hint: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex w-full items-start gap-3 rounded-lg border border-line bg-surface p-3 text-start hover:border-accent hover:bg-accent-soft focus-visible:outline-2 focus-visible:outline-accent"
    >
      <MethodArt kind={kind} size={36} />
      <span className="flex flex-col gap-0.5">
        <span className="text-sm font-semibold text-fg">{title}</span>
        <span className="text-xs text-fg-muted">{hint}</span>
      </span>
    </button>
  );
}

function BackToChoice({ dispatch }: { dispatch: Dispatch<SignInEvent> }) {
  const t = useT(mfaMessages);
  return (
    <Button variant="ghost" size="sm" className="self-start" onClick={() => dispatch({ type: "choose", method: null })}>
      {t("back")}
    </Button>
  );
}

function TotpEnrol({ ticket, dispatch, guard }: { ticket: string; dispatch: Dispatch<SignInEvent>; guard: Guard }) {
  const [options, setOptions] = useState<TotpOptions | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    guard(() => totpOptions(ticket)).then(
      (o) => live && setOptions(o),
      (e: unknown) => live && setError(mfaErrorText(e)),
    );
    return () => {
      live = false;
    };
  }, [ticket]); // eslint-disable-line react-hooks/exhaustive-deps
  if (error) return <ErrorLine>{error}</ErrorLine>;
  if (!options) return <Loading />;
  return (
    <TotpSetup
      options={options}
      onConfirm={async (code) => {
        const result = await guard(() => enrolTotp(options.challenge_id, code, ticket));
        dispatch({ type: "enrolled", result });
      }}
    />
  );
}
