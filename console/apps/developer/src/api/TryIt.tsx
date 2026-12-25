import { useId, useState } from "react";
import { clsx } from "clsx";
import { Play, ShieldAlert, Terminal } from "lucide-react";
import { formatBytes, formatNumber, useT } from "@openkaldera/app-sdk";
import { Button, ErrorState, Input, Select } from "@openkaldera/ui";
import { Code } from "../markdown/Markdown";
import { messages } from "../messages";
import { baseFor, deref, exampleOf, type JsonObject, type Operation, type Param, type Service } from "./openapi";
import { buildUrl, canSend, curl, missing, send, type TryResult } from "./request";

const initial = (doc: JsonObject, p: Param): string => {
  const s = deref(doc, p.schema ?? undefined).node;
  const v = p.example ?? s?.default ?? (p.in === "path" ? s?.example : undefined);
  return v === undefined || v === null ? "" : Array.isArray(v) ? v.join(",") : String(v);
};

function statusTone(status: number) {
  return status < 300 ? "bg-ok-soft text-ok" : status < 500 ? "bg-warn-soft text-warn" : "bg-bad-soft text-bad";
}

function ParamInput({ doc, p, value, onChange }: { doc: JsonObject; p: Param; value: string; onChange: (v: string) => void }) {
  const t = useT(messages);
  const id = useId();
  const s = deref(doc, p.schema ?? undefined).node;
  const values = Array.isArray(s?.enum) ? s.enum.map(String) : null;
  return (
    <div className="grid gap-1 sm:grid-cols-[12rem_minmax(0,1fr)] sm:items-center">
      <label htmlFor={id} className="flex min-w-0 items-baseline gap-2 text-sm">
        <code translate="no" className="truncate font-mono font-semibold text-fg">{p.name}</code>
        <span className="text-xs text-fg-subtle">{p.in === "path" ? t("inPath") : t("inQuery")}</span>
        {p.required && <span className="text-xs text-bad">{t("required")}</span>}
      </label>
      {values ? (
        <Select id={id} value={value} onChange={(e) => onChange(e.target.value)} options={[...(p.required ? [] : [{ value: "", label: t("anyOption") }]), ...values.map((v) => ({ value: v, label: v }))]} />
      ) : (
        <Input id={id} value={value} onChange={(e) => onChange(e.target.value)} placeholder={s?.type === "array" ? t("listPlaceholder") : String(s?.format ?? s?.type ?? "")} className="font-mono" />
      )}
    </div>
  );
}

function Result({ r }: { r: TryResult }) {
  const t = useT(messages);
  return (
    <div className="space-y-2" aria-live="polite">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
        <span className={clsx("rounded-md px-2 py-0.5 font-mono text-sm font-bold", statusTone(r.status))}>
          {r.status} {r.statusText}
        </span>
        <span className="tabular-nums text-fg-muted">{t("timing", { ms: formatNumber(r.ms) })}</span>
        <span className="tabular-nums text-fg-muted">{formatBytes(r.bytes)}</span>
        {r.contentType && <span className="font-mono text-xs text-fg-subtle">{r.contentType}</span>}
      </div>
      {r.body ? <Code text={r.body} lang={r.json ? "json" : ""} label={t("responseBody")} /> : <p className="text-sm text-fg-muted">{r.bytes ? t("binaryBody") : t("emptyBody")}</p>}
      {r.truncated && <p className="text-xs text-fg-subtle">{t("truncated")}</p>}
    </div>
  );
}

/** A form for the operation's parameters; GET is sent with the person's own access, anything else shown as curl. */
export function TryIt({ service, op }: { service: Service; op: Operation }) {
  const t = useT(messages);
  const fields = op.params.filter((p) => p.in === "path" || p.in === "query");
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(fields.map((p) => [p.name, initial(service.doc, p)])));
  const [state, setState] = useState<{ busy: boolean; result?: TryResult; error?: unknown }>({ busy: false });
  const base = baseFor(service.api, op.path);
  const url = buildUrl(base ?? "", op.path, fields, values);
  const absent = missing(op.path, values);
  const origin = typeof window === "undefined" ? "" : window.location.origin;
  const media = op.body?.content[0];
  const body = media ? JSON.stringify(media.examples[0]?.value ?? exampleOf(service.doc, media.schema ?? undefined), null, 2) : undefined;
  const command = curl(op.method, `${origin}${url}`, body, media?.type);
  const readOnly = canSend(op.method);

  const run = async () => {
    setState({ busy: true });
    try {
      setState({ busy: false, result: await send(op.method, url) });
    } catch (error) {
      setState({ busy: false, error });
    }
  };

  return (
    <section aria-label={t("tryIt")} className="rounded-lg border border-accent/30 bg-accent-soft/30 p-4">
      <h4 className="mb-3 flex items-center gap-2 text-sm font-semibold text-fg">
        <Play aria-hidden className="size-4 text-accent" />
        {t("tryIt")}
      </h4>
      {!base && <p className="mb-3 text-sm text-fg-muted">{t("notProxied")}</p>}
      {readOnly && base ? (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!absent.length) void run();
          }}
        >
          {fields.length > 0 && (
            <div className="space-y-2">
              {fields.map((p) => (
                <ParamInput key={`${p.in}-${p.name}`} doc={service.doc} p={p} value={values[p.name] ?? ""} onChange={(v) => setValues((s) => ({ ...s, [p.name]: v }))} />
              ))}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" variant="primary" size="sm" loading={state.busy} disabled={absent.length > 0} disabledReason={absent.length ? t("fillPath", { names: absent.join(", ") }) : undefined}>
              <Play aria-hidden className="size-3.5" />
              {t("send")}
            </Button>
            <code translate="no" className="min-w-0 break-all font-mono text-xs text-fg-muted">
              {op.method.toUpperCase()} {url}
            </code>
          </div>
          <p className="text-xs text-fg-subtle">{t("sendsAsYou")}</p>
          {state.error !== undefined && <ErrorState error={state.error} />}
          {state.result && <Result r={state.result} />}
        </form>
      ) : (
        <div className="space-y-3">
          {!readOnly && (
            <p className="flex items-start gap-2 text-sm text-fg-muted">
              <ShieldAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-warn" />
              {t("notSent")}
            </p>
          )}
        </div>
      )}
      <details className="group mt-3" open={!readOnly || !base}>
        <summary className="inline-flex cursor-pointer items-center gap-1.5 text-sm text-fg-muted hover:text-fg">
          <Terminal aria-hidden className="size-4" />
          {t("asCurl")}
        </summary>
        <div className="mt-2">
          <Code text={command} lang="sh" label={t("curlLabel")} />
          <p className="mt-1 text-xs text-fg-subtle">{t("tokenPlaceholder")}</p>
        </div>
      </details>
    </section>
  );
}
