import { useState, type FormEvent } from "react";
import { useT } from "@kalderaio/app-sdk";
import { ApiError, useChangeBindings, useIssueServiceToken, useServiceTokens } from "@kalderaio/sdk";
import { Button, Dialog, ErrorState, Field, inputClass, OneTimeSecret } from "@kalderaio/ui";
import { createSite, isRetired, stationResource, useNetwork, useRegistryWrite } from "@kalderaio/registry";
import { stationsMessages } from "../messages";
import { agentSettings, stationsNeedingToken } from "./model";

type Step = "station" | "token" | "done";

/**
 * Registering a station: its place in the registry (read by the device and ingest services within 30 s)
 * and a device token, by default one that never expires, copied once with the agent's settings.
 */
export function RegisterStation({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useT(stationsMessages);
  const net = useNetwork();
  const tokens = useServiceTokens();
  const issue = useIssueServiceToken();
  const bind = useChangeBindings();
  const [step, setStep] = useState<Step>("station");
  const [mode, setMode] = useState<"existing" | "new">("existing");
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [lat, setLat] = useState("");
  const [lon, setLon] = useState("");
  const [elev, setElev] = useState("");
  const [lifetime, setLifetime] = useState<"never" | "5y" | "1y">("never");
  const [error, setError] = useState<string | null>(null);

  const doc = net.data;
  const candidates = doc ? stationsNeedingToken(doc, tokens.data ?? []) : [];
  const create = useRegistryWrite(() =>
    createSite({
      kind: "station",
      display_name: name.trim(),
      code: code.trim().toUpperCase(),
      network_code: doc?.networks[0]?.code ?? "XX",
      roles: ["instrument-host"],
      owner_unit_id: doc?.units[0]?.id,
      monitors: doc?.volcanoes[0] ? [doc.volcanoes[0].id] : [],
      lat: Number(lat),
      lon: Number(lon),
      elevation_m: Number(elev) || 0,
      classification: "restricted",
    }),
  );
  const stationCode = mode === "existing" ? code : code.trim().toUpperCase();
  const existsInRegistry = (c: string) => doc?.sites.some((s) => s.kind === "station" && s.code === c && !isRetired(s)) ?? false;

  const next = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (step === "station") {
      if (mode === "existing") {
        if (!code) return setError(t("regPickStation"));
      } else {
        if (!/^[A-Za-z0-9]{1,5}$/.test(code.trim())) return setError(t("regCodeRule"));
        if (existsInRegistry(code.trim().toUpperCase())) return setError(t("regCodeTaken", { code: code.trim().toUpperCase() }));
        if (!name.trim()) return setError(t("regNameNeeded"));
        if (!(Number(lat) >= -90 && Number(lat) <= 90 && lat !== "") || !(Number(lon) >= -180 && Number(lon) <= 180 && lon !== "")) return setError(t("regPositionNeeded"));
        try {
          await create.mutateAsync();
        } catch (err) {
          return setError(err instanceof Error ? err.message : String(err));
        }
      }
      setStep("token");
      return;
    }
    if (step === "token") {
      const subject = stationCode;
      issue.mutate(lifetime === "never" ? { kind: "device", subject, never_expires: true } : { kind: "device", subject, ttl_hours: lifetime === "5y" ? 24 * 365 * 5 : 24 * 365 }, {
        onSuccess: () => {
          setStep("done");
          const resource = stationResource(doc, stationCode);
          if (resource) bind.mutate({ grant: [{ resource, role: "device", principal: `device:${stationCode}` }] });
        },
        onError: (err) => setError(err instanceof ApiError ? err.message : t("regTokenFailed")),
      });
    }
  };

  const footer =
    step === "done" ? (
      <Button variant="primary" onClick={onClose}>
        {t("regFinish")}
      </Button>
    ) : (
      <>
        <Button variant="ghost" onClick={onClose}>
          {t("regCancel")}
        </Button>
        <Button type="submit" form="register-station" variant="primary" disabled={create.isPending || issue.isPending}>
          {step === "station" ? (create.isPending ? t("regCreating") : t("regNext")) : issue.isPending ? t("regIssuing") : t("regIssue")}
        </Button>
      </>
    );

  return (
    <Dialog open={open} title={t("regTitle")} description={t(`regStep_${step}`)} onClose={onClose} footer={footer}>
      <ol aria-label={t("regProgress")} className="mb-5 flex gap-2 text-xs">
        {(["station", "token", "done"] as const).map((s, i) => (
          <li key={s} aria-current={s === step ? "step" : undefined} className="flex-1 rounded-md border border-line px-2.5 py-1.5 text-fg-muted aria-[current=step]:border-accent aria-[current=step]:bg-accent-soft aria-[current=step]:font-medium aria-[current=step]:text-fg">
            {i + 1}. {t(`regStepName_${s}`)}
          </li>
        ))}
      </ol>

      <form id="register-station" onSubmit={next} className="flex flex-col gap-4">
        {step === "station" && (
          <>
            <fieldset className="flex flex-col gap-2">
              <legend className="sr-only">{t("regWhich")}</legend>
              <label className="flex items-center gap-2 text-sm">
                <input type="radio" name="reg-mode" checked={mode === "existing"} onChange={() => setMode("existing")} className="size-4 accent-accent" />
                {t("regExisting", { count: candidates.length })}
              </label>
              <label className="flex items-center gap-2 text-sm">
                <input type="radio" name="reg-mode" checked={mode === "new"} onChange={() => { setMode("new"); setCode(""); }} className="size-4 accent-accent" />
                {t("regNew")}
              </label>
            </fieldset>
            {mode === "existing" ? (
              <Field label={t("regStation")} hint={t("regExistingHint")}>
                <select className={inputClass} value={code} onChange={(e) => setCode(e.target.value)}>
                  <option value="">{t("regChoose")}</option>
                  {candidates.map((c) => (
                    <option key={c.code} value={c.code}>
                      {c.code} · {c.name}
                      {c.hasToken ? ` (${t("regHasToken")})` : ""}
                    </option>
                  ))}
                </select>
              </Field>
            ) : (
              <div className="grid gap-4 md:grid-cols-2">
                <Field label={t("regCode")} hint={t("regCodeRule")}>
                  <input className={inputClass} value={code} maxLength={5} onChange={(e) => setCode(e.target.value.toUpperCase())} />
                </Field>
                <Field label={t("regName")}>
                  <input className={inputClass} value={name} onChange={(e) => setName(e.target.value)} />
                </Field>
                <Field label={t("regLat")}>
                  <input className={inputClass} inputMode="decimal" value={lat} onChange={(e) => setLat(e.target.value)} />
                </Field>
                <Field label={t("regLon")}>
                  <input className={inputClass} inputMode="decimal" value={lon} onChange={(e) => setLon(e.target.value)} />
                </Field>
                <Field label={t("regElev")}>
                  <input className={inputClass} inputMode="numeric" value={elev} onChange={(e) => setElev(e.target.value)} />
                </Field>
                <p className="self-end text-xs text-fg-muted">{t("regNewHint")}</p>
              </div>
            )}
          </>
        )}

        {step === "token" && (
          <>
            <p className="text-sm text-fg">{t("regTokenFor", { code: stationCode })}</p>
            <Field label={t("regLifetime")} hint={lifetime === "never" ? t("regNeverHint") : t("regExpiringHint")}>
              <select className={inputClass} value={lifetime} onChange={(e) => setLifetime(e.target.value as typeof lifetime)}>
                <option value="never">{t("regNever")}</option>
                <option value="5y">{t("reg5y")}</option>
                <option value="1y">{t("reg1y")}</option>
              </select>
            </Field>
          </>
        )}

        {step === "done" && issue.data && (
          <>
            <OneTimeSecret title={t("regCopyNow")} secret={issue.data.token} />
            <section>
              <h3 className="mb-1 text-sm font-medium text-fg">{t("regAgentTitle")}</h3>
              <pre className="overflow-x-auto rounded-md bg-surface-2 p-3 font-mono text-xs text-fg">{agentSettings(stationCode, { token: t("regTokenAbove"), ingest: t("regIngestAddress"), device: t("regDeviceAddress") })}</pre>
              <p className="mt-2 text-xs text-fg-muted">{t("regAfter", { code: stationCode })}</p>
            </section>
            {bind.isError && <ErrorState error={new Error(t("regBindFailed", { code: stationCode, reason: bind.error.message }))} />}
          </>
        )}

        {error && <ErrorState error={new Error(error)} />}
      </form>
    </Dialog>
  );
}
