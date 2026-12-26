import { useEffect, useReducer, useState } from "react";
import { Moon, Sun } from "lucide-react";
import { Navigate, useNavigate } from "react-router";
import { ApiError, apiFetch, mfaMessages, statusResponseSchema, useLogin, usePublicSettings, useSession } from "@openkaldera/sdk";
import { applyDefaultLocale, useT } from "@openkaldera/i18n";
import { Button, Card, Field, inputClass, Logo, PasswordInput, useTheme, type Theme } from "@openkaldera/ui";
import { shellMessages } from "./messages";
import { initialSignIn, signInReducer } from "./signInFlow";
import { SecondStep } from "./SignInSecondStep";

/** Sign-in with a platform account (IAM), or a static access token for break-glass and automation. */
export function SignIn() {
  // The observatory's name and its default language and theme, before anyone has signed in.
  const pub = usePublicSettings();
  const observatory = pub.data?.observatory.name || pub.data?.observatory.short_name || "";
  const defaults = pub.data?.defaults;
  const [theme, setTheme] = useTheme(defaults?.theme === "light" || defaults?.theme === "dark" ? defaults.theme : "system");
  useEffect(() => {
    if (defaults?.language === "en" || defaults?.language === "id") applyDefaultLocale(defaults.language);
  }, [defaults?.language]);
  const t = useT(shellMessages);
  const { token, signIn } = useSession();
  const navigate = useNavigate();
  const login = useLogin();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [legacy, setLegacy] = useState("");
  const [legacyError, setLegacyError] = useState<string | null>(null);
  const [legacyBusy, setLegacyBusy] = useState(false);
  const [flow, dispatch] = useReducer(signInReducer, initialSignIn);
  const tm = useT(mfaMessages);
  useEffect(() => {
    if (flow.step === "done") signIn(flow.token);
  }, [flow, signIn]);

  if (token) return <Navigate to="/" replace />;

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    login.mutate(
      { email: email.trim(), password },
      {
        onSuccess: (res) => {
          if ("mfa" in res) setPassword("");
          dispatch({ type: "login", result: res });
        },
      },
    );
  };

  const submitToken = async (e: React.FormEvent) => {
    e.preventDefault();
    const candidate = legacy.trim();
    if (candidate === "") {
      setLegacyError(t("enterToken"));
      return;
    }
    setLegacyBusy(true);
    setLegacyError(null);
    try {
      await apiFetch("/api/device/v1/stations/status", statusResponseSchema, {
        headers: { Authorization: `Bearer ${candidate}` },
      });
      signIn(candidate);
      navigate("/", { replace: true });
    } catch (err) {
      setLegacyError(err instanceof ApiError && err.status === 401 ? t("tokenRejected") : t("platformUnreachable"));
    } finally {
      setLegacyBusy(false);
    }
  };

  const error = login.error
    ? login.error instanceof ApiError && login.error.status === 401
      ? t("wrongPassword")
      : login.error instanceof ApiError && login.error.status === 403
        ? login.error.code === "temporary_password_expired"
          ? t("temporaryExpired")
          : /expired/i.test(login.error.message)
          ? t("accountExpired")
          : login.error.message
        : t("iamUnreachable")
    : null;

  return (
    <div className="relative flex min-h-full flex-col bg-canvas">
      <div className="absolute end-3 top-3">
        <ThemeToggle theme={theme} onTheme={setTheme} />
      </div>
      <main id="main" className="flex flex-1 items-center justify-center px-4 py-12">
        <div className={`w-full ${flow.step === "password" ? "max-w-sm" : "max-w-md"}`}>
          <Card className="p-6">
            <div className="mb-6 flex items-center gap-3">
              <Logo size={40} />
              <div>
                <h1 className="text-base font-semibold text-fg">{t("signInTitle")}</h1>
                <p className="text-xs text-fg-muted">{observatory || t("platformConsole")}</p>
              </div>
            </div>
            {flow.step === "newPassword" || flow.step === "verify" || flow.step === "enrol" || flow.step === "codes" ? (
              <SecondStep state={flow} dispatch={dispatch} />
            ) : (
              <>
                {flow.step === "password" && flow.expired && (
                  <p role="alert" className="mb-4 text-sm font-medium text-bad">
                    {tm("errExpired")}
                  </p>
                )}
                <form onSubmit={submit} className="flex flex-col gap-4">
                  <Field label={t("email")}>
                    <input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} className={inputClass} required />
                  </Field>
                  <Field label={t("password")} error={error}>
                    <PasswordInput
                      autoComplete="current-password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      aria-invalid={error ? true : undefined}
                      required
                    />
                  </Field>
                  <Button type="submit" variant="primary" loading={login.isPending}>
                    {t("signIn")}
                  </Button>
                </form>

                <details className="mt-6 border-t border-line pt-4 text-sm">
                  <summary className="cursor-pointer text-fg-muted hover:text-fg">{t("useToken")}</summary>
                  <form onSubmit={submitToken} className="mt-3 flex flex-col gap-3">
                    <Field label={t("accessToken")} error={legacyError} hint={t("accessTokenHint")}>
                      <PasswordInput autoComplete="off" value={legacy} onChange={(e) => setLegacy(e.target.value)} />
                    </Field>
                    <Button type="submit" loading={legacyBusy}>
                      {t("continueWithToken")}
                    </Button>
                  </form>
                </details>
              </>
            )}
          </Card>
        </div>
      </main>
      <footer className="px-4 pb-6 text-center text-xs text-fg-muted">
        {t("copyright", { year: new Date().getFullYear() })}
        {" · "}
        <a
          href="https://www.gnu.org/licenses/agpl-3.0.html"
          target="_blank"
          rel="noreferrer"
          title={t("licence")}
          aria-label={t("licence")}
          className="underline-offset-2 hover:text-fg hover:underline focus-visible:outline-2 focus-visible:outline-accent"
        >
          {t("licenceName")}
        </a>
      </footer>
    </div>
  );
}

/** One icon that flips between light and dark; the choice is the one the account menu keeps after signing in. */
function ThemeToggle({ theme, onTheme }: { theme: Theme; onTheme: (t: Theme) => void }) {
  const t = useT(shellMessages);
  const dark = theme === "dark" || (theme === "system" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-color-scheme: dark)").matches);
  const Icon = dark ? Sun : Moon;
  const label = dark ? t("switchToLight") : t("switchToDark");
  return (
    <button
      type="button"
      onClick={() => onTheme(dark ? "light" : "dark")}
      aria-label={label}
      title={label}
      className="rounded-lg p-2 text-fg-muted hover:bg-surface-2 hover:text-fg focus-visible:outline-2 focus-visible:outline-accent"
    >
      <Icon aria-hidden className="size-5" />
    </button>
  );
}
