/** The pieces of two-step sign-in shared by the sign-in page, the step-up dialog and the profile's Security section. */
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Download } from "lucide-react";
import qrcode from "qrcode-generator";
import { format, useT } from "@openkaldera/i18n";
import { Button, Checkbox, CopyButton, Field, inputClass } from "@openkaldera/ui";
import { ApiError } from "./api";
import { totpDigits, type TotpOptions, type VerifyInput } from "./mfa";
import { mfaMessages } from "./mfaMessages";
import { PasskeyCancelled, webauthnSupported } from "./webauthn";

/** A small drawing of a factor: a key for passkeys, a phone showing a code, a sheet of codes. */
export function MethodArt({ kind, size = 40 }: { kind: "passkey" | "app" | "codes"; size?: number }) {
  return (
    <svg viewBox="0 0 40 40" width={size} height={size} aria-hidden className="shrink-0 text-accent" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
      <rect x="1" y="1" width="38" height="38" rx="10" className="fill-accent-soft" stroke="none" />
      {kind === "passkey" && (
        <>
          <circle cx="15" cy="17" r="6" />
          <circle cx="15" cy="17" r="2" />
          <path d="M20 21l9 9m-3-3l2.5-2.5m-5.5-.5l2.5-2.5" />
        </>
      )}
      {kind === "app" && (
        <>
          <rect x="12" y="7" width="16" height="26" rx="3" />
          <path d="M18 29h4" />
          <path d="M15.5 15h2m2.5 0h2m2.5 0h0M15.5 20h2m2.5 0h2m2.5 0h0" strokeWidth={2.4} />
        </>
      )}
      {kind === "codes" && (
        <>
          <path d="M12 8h12l5 5v19H12z" />
          <path d="M24 8v5h5" />
          <path d="M16 18h9M16 22h9M16 26h6" />
        </>
      )}
    </svg>
  );
}

/** What went wrong with a second factor, in the person's words. */
export function mfaErrorText(e: unknown): string {
  const m = (k: keyof (typeof mfaMessages)["en"], v?: Record<string, number>) => format(mfaMessages, k, v);
  if (e instanceof PasskeyCancelled) return m("errCancelled");
  if (!(e instanceof ApiError)) return e instanceof Error ? e.message : String(e);
  if (e.code === "mfa_invalid") return m("errInvalid");
  if (e.code === "ticket_expired") return m("errExpired");
  if (e.code === "mfa_last_factor") return m("errLastFactor");
  if (e.code === "no_passkey") return m("errNoPasskey");
  if (e.status === 429) return e.retryAfter ? m("errTooMany", { seconds: e.retryAfter }) : m("errTooManyLater");
  if (e.status === 0) return m("errUnreachable");
  return e.message;
}

/** Runs one async action at a time and keeps its error as text. */
export function useMfaAction() {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = async (key: string, fn: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(key);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(mfaErrorText(e));
    } finally {
      setBusy(null);
    }
  };
  return { busy, error, setError, run };
}

export function ErrorLine({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="break-words text-sm font-medium text-bad">
      {children}
    </p>
  );
}

/**
 * The second step: a passkey first, then a code from the authenticator app, then a recovery code.
 * `methods` lists what the person has; `passkey` is whether a passkey prompt can be offered.
 */
export function SecondFactorForm({ methods, passkey, onVerify }: { methods: string[]; passkey: boolean; onVerify: (v: VerifyInput) => Promise<void> }) {
  const t = useT(mfaMessages);
  const hasApp = methods.includes("totp");
  const hasRecovery = methods.includes("recovery");
  const showPasskey = passkey && methods.includes("webauthn") && webauthnSupported();
  const [mode, setMode] = useState<"totp" | "recovery">(hasApp ? "totp" : "recovery");
  const [code, setCode] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const switched = useRef(false);
  const a = useMfaAction();
  const showCode = mode === "totp" ? hasApp : hasRecovery;

  useEffect(() => {
    if (switched.current) input.current?.focus();
  }, [mode]);

  const switchTo = (m: "totp" | "recovery") => {
    switched.current = true;
    setCode("");
    a.setError(null);
    setMode(m);
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void a.run("code", () => onVerify({ method: mode, code: mode === "totp" ? totpDigits(code) : code }));
  };

  return (
    <div className="flex flex-col gap-4">
      {showPasskey && (
        <>
          <Button variant="primary" size="lg" loading={a.busy === "webauthn"} onClick={() => void a.run("webauthn", () => onVerify({ method: "webauthn" }))}>
            {a.busy !== "webauthn" && <PasskeyGlyph />}
            {t("usePasskey")}
          </Button>
          <p className="-mt-2 text-xs text-fg-muted">{t("usePasskeyHint")}</p>
          {showCode && (
            <div className="flex items-center gap-3 text-xs text-fg-muted" aria-hidden>
              <span className="h-px flex-1 bg-line" />
              {t("or")}
              <span className="h-px flex-1 bg-line" />
            </div>
          )}
        </>
      )}
      {showCode && (
        <form onSubmit={submit} className="flex flex-col gap-3">
          <Field label={mode === "totp" ? t("appCode") : t("recoveryCode")} hint={mode === "totp" ? t("appCodeHint") : t("recoveryCodeHint")}>
            {mode === "totp" ? (
              <input
                ref={input}
                key="totp"
                className={`${inputClass} font-mono tracking-[0.3em]`}
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="[0-9 ]{6,7}"
                maxLength={7}
                value={code}
                onChange={(e) => setCode(e.target.value)}
                required
              />
            ) : (
              <input ref={input} key="recovery" className={`${inputClass} font-mono`} autoComplete="off" autoCapitalize="none" spellCheck={false} value={code} onChange={(e) => setCode(e.target.value)} required />
            )}
          </Field>
          <Button type="submit" variant={showPasskey ? "secondary" : "primary"} loading={a.busy === "code"}>
            {t("verify")}
          </Button>
        </form>
      )}
      {a.error && <ErrorLine>{a.error}</ErrorLine>}
      {mode === "totp" && hasRecovery && (
        <Button variant="link" className="self-start" onClick={() => switchTo("recovery")}>
          {t("useRecovery")}
        </Button>
      )}
      {mode === "recovery" && hasApp && (
        <Button variant="link" className="self-start" onClick={() => switchTo("totp")}>
          {t("useApp")}
        </Button>
      )}
    </div>
  );
}

function PasskeyGlyph() {
  return (
    <svg viewBox="0 0 20 20" aria-hidden className="size-5" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round">
      <circle cx="7" cy="8" r="4" />
      <path d="M10 11l6 6m-2-2l1.5-1.5" />
    </svg>
  );
}

/** Names a new passkey, then asks the browser to create it. */
export function PasskeyNameForm({ onCreate, autoFocus }: { onCreate: (name: string) => Promise<void>; autoFocus?: boolean }) {
  const t = useT(mfaMessages);
  const [name, setName] = useState("");
  const a = useMfaAction();
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        void a.run("create", () => onCreate(name.trim()));
      }}
    >
      <Field label={t("passkeyName")} hint={t("passkeyNameHint")}>
        <input className={inputClass} value={name} maxLength={64} onChange={(e) => setName(e.target.value)} required autoFocus={autoFocus} />
      </Field>
      <Button type="submit" variant="primary" className="self-start" loading={a.busy === "create"}>
        {t("createPasskey")}
      </Button>
      {a.error && <ErrorLine>{a.error}</ErrorLine>}
    </form>
  );
}

/** Groups a base32 key in fours, as authenticator apps show it. */
export const groupSecret = (secret: string) => (secret.match(/.{1,4}/g) ?? []).join(" ");

/** Draws `text` as a QR code in the browser, dark on white so phone cameras read it in either theme. */
export function QrCode({ text, label, size = 168 }: { text: string; label: string; size?: number }) {
  const qr = qrcode(0, "M");
  qr.addData(String.fromCharCode(...new TextEncoder().encode(text)), "Byte");
  qr.make();
  const n = qr.getModuleCount();
  const quiet = 4;
  let d = "";
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c + quiet} ${r + quiet}h1v1h-1z`;
  return (
    <svg role="img" aria-label={label} width={size} height={size} viewBox={`0 0 ${n + 2 * quiet} ${n + 2 * quiet}`} shapeRendering="crispEdges" className="shrink-0 rounded-md">
      <rect width="100%" height="100%" fill="#fff" />
      <path d={d} fill="#000" />
    </svg>
  );
}

/** Adds an authenticator app: a QR code to scan (or the key to type in, or its otpauth link), then the first code it shows. */
export function TotpSetup({ options, onConfirm }: { options: TotpOptions; onConfirm: (code: string) => Promise<void> }) {
  const t = useT(mfaMessages);
  const [code, setCode] = useState("");
  const a = useMfaAction();
  const step1 = useId();
  return (
    <div className="flex flex-col gap-5">
      <section aria-labelledby={step1} className="flex gap-3">
        <MethodArt kind="app" size={36} />
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <h3 id={step1} className="text-sm font-semibold text-fg">
            1. {t("totpStep1")}
          </h3>
          <p className="text-xs text-fg-muted">{t("totpStep1Hint")}</p>
          <QrCode text={options.uri} label={t("totpQr")} />
          <p className="text-xs text-fg-muted">{t("totpManual")}</p>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-medium text-fg">{t("totpSecret")}</span>
            <code translate="no" className="select-all break-all rounded-md bg-surface-2 px-2 py-1 font-mono text-sm text-fg">
              {groupSecret(options.secret)}
            </code>
            <CopyButton text={options.secret} label={t("copySecret")} />
          </div>
          <details className="text-xs">
            <summary className="cursor-pointer text-fg-muted hover:text-fg">{t("totpLink")}</summary>
            <p className="mt-1 text-fg-muted">{t("totpLinkHint")}</p>
            <div className="mt-1 flex items-start gap-2">
              <code translate="no" className="min-w-0 flex-1 select-all break-all rounded-md bg-surface-2 p-2 font-mono text-xs text-fg">
                {options.uri}
              </code>
              <CopyButton text={options.uri} label={t("totpLink")} />
            </div>
          </details>
        </div>
      </section>
      <form
        className="flex flex-col gap-3 ps-12"
        onSubmit={(e) => {
          e.preventDefault();
          void a.run("confirm", () => onConfirm(totpDigits(code)));
        }}
      >
        <h3 className="text-sm font-semibold text-fg">2. {t("totpStep2")}</h3>
        <Field label={t("appCode")} hint={t("appCodeHint")}>
          <input className={`${inputClass} max-w-40 font-mono tracking-[0.3em]`} inputMode="numeric" autoComplete="one-time-code" pattern="[0-9 ]{6,7}" maxLength={7} value={code} onChange={(e) => setCode(e.target.value)} required />
        </Field>
        <Button type="submit" variant="primary" className="self-start" loading={a.busy === "confirm"}>
          {t("confirmCode")}
        </Button>
        {a.error && <ErrorLine>{a.error}</ErrorLine>}
      </form>
    </div>
  );
}

/** Recovery codes, shown once: copy, download, and (when `onDone` is given) confirm they are saved. */
export function RecoveryCodes({ codes, onDone, doneLabel }: { codes: string[]; onDone?: () => void; doneLabel?: string }) {
  const t = useT(mfaMessages);
  const [saved, setSaved] = useState(false);
  const title = useId();
  const text = codes.join("\n");
  const download = () => {
    const url = URL.createObjectURL(new Blob([`${text}\n`], { type: "text/plain" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "recovery-codes.txt";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  return (
    <section aria-labelledby={title} className="flex flex-col gap-3 rounded-lg border border-warn/40 bg-warn-soft p-4">
      <div className="flex items-start gap-3">
        <MethodArt kind="codes" size={36} />
        <div>
          <h3 id={title} className="text-sm font-semibold text-fg">
            {t("codesTitle")}
          </h3>
          <p className="mt-1 text-xs text-fg-muted">{t("codesIntro")}</p>
        </div>
      </div>
      <ol aria-label={t("codesList")} translate="no" className="grid grid-cols-2 gap-x-6 gap-y-1 rounded-md bg-surface p-3 font-mono text-sm text-fg sm:grid-cols-2">
        {codes.map((c) => (
          <li key={c} className="select-all">
            {c}
          </li>
        ))}
      </ol>
      <div className="flex flex-wrap items-center gap-2">
        <CopyButton text={text} label={t("copyCodes")} />
        <Button size="sm" onClick={download}>
          <Download aria-hidden className="size-3.5" />
          {t("downloadCodes")}
        </Button>
      </div>
      {onDone && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-warn/30 pt-3">
          <Checkbox checked={saved} onChange={setSaved}>
            {t("codesSaved")}
          </Checkbox>
          <Button variant="primary" disabled={!saved} onClick={onDone}>
            {doneLabel ?? t("continue")}
          </Button>
        </div>
      )}
    </section>
  );
}
