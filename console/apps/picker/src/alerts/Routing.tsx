/** Where alerts go: routes to channels, escalations with their delay. Secrets are redacted by the server. */
import { useState } from "react";
import clsx from "clsx";
import { ArrowRight, Timer } from "lucide-react";
import { useT } from "@openkaldera/app-sdk";
import { Button, Card, CardHeader, EmptyState, ErrorState, Loading } from "@openkaldera/ui";
import { testChannel, useRouting, type Routing as RoutingDoc } from "../api";
import { pickerMessages } from "../messages";
import { ChannelIcon } from "./ChannelIcon";
import { formatWindow } from "./format";

export function Routing({ canTest }: { canTest: boolean }) {
  const t = useT(pickerMessages);
  const q = useRouting();
  return (
    <Card className="mb-6">
      <CardHeader title={t("routingTitle")} description={q.data?.language ? t("routingDescription", { language: q.data.language.toUpperCase() }) : t("routingDescriptionPlain")} />
      <div className="p-4">
        {q.isError ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : q.isPending ? (
          <Loading label={t("loading")} />
        ) : !q.data.routes.length && !q.data.channels.length ? (
          <EmptyState title={t("routingNone")} description={t("routingNoneBody")} />
        ) : (
          <div className="grid gap-6 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
            <Routes doc={q.data} />
            <Channels doc={q.data} canTest={canTest} />
          </div>
        )}
      </div>
    </Card>
  );
}

function Routes({ doc }: { doc: RoutingDoc }) {
  const t = useT(pickerMessages);
  const kinds = new Map(doc.channels.map((c) => [c.name, c.kind]));
  const any = t("routingAny");
  return (
    <section aria-labelledby="routes-h">
      <h3 id="routes-h" className="type-eyebrow mb-2">{t("routingRoutes")}</h3>
      <ul className="flex flex-col gap-2">
        {doc.routes.map((r) => (
          <li key={r.name} className="flex flex-wrap items-center gap-2 rounded-lg border border-line bg-surface px-3 py-2">
            <span className="min-w-[7rem] font-semibold">{r.name}</span>
            <span className="flex flex-wrap gap-1 text-xs">
              <Cond label={t("routingSeverities")} values={r.severities} any={any} />
              <Cond label={t("routingRules")} values={r.rules} any={any} />
              {r.volcanoes.length > 0 && <Cond label={t("routingVolcanoes")} values={r.volcanoes} any={any} />}
              {r.escalate_after_s === null && <Cond label={t("routingTransitions")} values={r.transitions.length ? r.transitions : ["firing", "resolved"]} any={any} />}
            </span>
            {r.escalate_after_s !== null && (
              <span className="inline-flex items-center gap-1 rounded-md bg-warn-soft px-1.5 py-0.5 text-xs font-semibold text-warn">
                <Timer aria-hidden className="size-3.5" />
                {t("routingEscalate", { after: formatWindow(r.escalate_after_s) })}
              </span>
            )}
            <ArrowRight aria-label={t("routingTo")} className="size-4 text-fg-muted" />
            <span className="flex flex-wrap gap-1">
              {r.channels.map((c) => (
                <span key={c} className="inline-flex items-center gap-1 rounded-md bg-accent-soft px-1.5 py-0.5 text-xs font-semibold text-accent">
                  <ChannelIcon kind={kinds.get(c) ?? ""} className="size-3.5" />
                  {c}
                </span>
              ))}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Cond({ label, values, any }: { label: string; values: string[]; any: string }) {
  return (
    <span className="rounded-md bg-surface-2 px-1.5 py-0.5">
      <span className="text-fg-muted">{label}: </span>
      <span className="font-medium">{values.length ? values.join(", ") : any}</span>
    </span>
  );
}

function Channels({ doc, canTest }: { doc: RoutingDoc; canTest: boolean }) {
  const t = useT(pickerMessages);
  const [state, setState] = useState<Record<string, { busy: boolean; ok?: boolean; error?: string }>>({});
  const test = async (name: string) => {
    setState((s) => ({ ...s, [name]: { busy: true } }));
    const r = await testChannel(name);
    setState((s) => ({ ...s, [name]: { busy: false, ok: r.ok, error: r.error } }));
  };
  return (
    <section aria-labelledby="channels-h">
      <h3 id="channels-h" className="type-eyebrow mb-2">{t("routingChannels")}</h3>
      <ul className="flex flex-col gap-2">
        {doc.channels.map((c) => {
          const s = state[c.name];
          return (
            <li key={c.name} className="rounded-lg border border-line bg-surface px-3 py-2">
              <div className="flex items-center gap-2">
                <span aria-hidden className="flex size-7 items-center justify-center rounded-full bg-accent-soft text-accent"><ChannelIcon kind={c.kind} className="size-4" /></span>
                <div className="min-w-0 flex-1">
                  <p className="font-semibold">{c.name}</p>
                  <p className="truncate text-xs text-fg-muted">{c.kind}{c.target ? ` · ${c.target}` : ""}</p>
                </div>
                {canTest && (
                  <Button size="sm" variant="ghost" loading={s?.busy} onClick={() => void test(c.name)}>
                    {t("routingTest")}
                  </Button>
                )}
              </div>
              {s && !s.busy && (
                <p role="status" className={clsx("mt-1 text-xs", s.ok ? "text-ok" : "text-bad")}>
                  {s.ok ? t("routingTestOk") : t("routingTestFailed", { error: s.error || "?" })}
                </p>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
