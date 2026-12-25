import { useEffect, useState } from "react";
import { CheckCircle2, FlaskConical, Plus, Settings2, XCircle } from "lucide-react";
import { useNotify } from "@openkaldera/app-sdk";
import { Button, Dialog, ErrorState, Field, Flashbar, Input, Loading, PageHeader, PasswordInput, Toggle } from "@openkaldera/ui";
import { useChannels, useSaveChannel, useTestChannel } from "../api/hooks";
import type { Channel } from "../api/schemas";
import { CHANNEL_FIELDS, fieldProblem, validAddress } from "../model/address";
import { usePerms } from "../shared/perms";
import { fmt, useBT } from "../text";
import { ChannelTile } from "./ChannelTile";

export function ChannelsPage() {
  const t = useBT();
  const perms = usePerms();
  const channels = useChannels();
  const [editing, setEditing] = useState<Channel | null>(null);
  const [testing, setTesting] = useState<Channel | null>(null);
  const canConfigure = perms.can("broadcast.channels.update");
  return (
    <>
      <PageHeader title={t("channelsTitle")} description={t("channelsDescription")} />
      {!canConfigure && !perms.pending && (
        <div className="mb-6">
          <Flashbar tone="info" title={t("ownerOnlyTitle")}>
            {t("ownerOnlyBody")}
          </Flashbar>
        </div>
      )}
      {channels.isPending ? (
        <Loading />
      ) : channels.isError ? (
        <ErrorState error={channels.error} onRetry={() => channels.refetch()} />
      ) : (
        <ul className="grid gap-4 md:grid-cols-2">
          {channels.data.map((c) => (
            <ChannelTile
              key={c.id}
              channel={c}
              headingLevel={2}
              footer={
                <>
                  <dl className="grid grid-cols-2 gap-x-4 gap-y-2 border-t border-line pt-3 text-sm sm:grid-cols-4">
                    <div>
                      <dt className="text-xs text-fg-muted">{t("rate")}</dt>
                      <dd className="tabular-nums text-fg">{t("perMinute", { n: fmt.num(c.rate_per_minute) })}</dd>
                    </div>
                    <div>
                      <dt className="text-xs text-fg-muted">{t("cost")}</dt>
                      <dd className="tabular-nums text-fg">{c.cost_per_message ? fmt.money(c.cost_per_message, c.currency) : t("free")}</dd>
                    </div>
                    <div>
                      <dt className="text-xs text-fg-muted">{t("optInRule")}</dt>
                      <dd className="text-fg">{c.requires_opt_in ? t("optInRequired") : t("optOutRespected")}</dd>
                    </div>
                    <div>
                      <dt className="text-xs text-fg-muted">{t("lastTest")}</dt>
                      <dd className="text-fg">
                        {c.last_test ? (
                          <span className="inline-flex items-center gap-1" title={c.last_test.to}>
                            {c.last_test.ok ? <CheckCircle2 aria-hidden className="size-3.5 text-ok" /> : <XCircle aria-hidden className="size-3.5 text-bad" />}
                            {fmt.ago(c.last_test.at)}
                          </span>
                        ) : (
                          "—"
                        )}
                      </dd>
                    </div>
                  </dl>
                  {canConfigure && (
                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" onClick={() => setEditing(c)}>
                        <Settings2 aria-hidden className="size-4" />
                        {c.status === "connected" ? t("configure") : t("setUp")}
                      </Button>
                      <Button size="sm" variant="ghost" disabled={c.status !== "connected"} disabledReason={c.status !== "connected" ? t("testNeedsConnection") : undefined} onClick={() => setTesting(c)}>
                        <FlaskConical aria-hidden className="size-4" />
                        {t("sendTest")}
                      </Button>
                    </div>
                  )}
                </>
              }
            />
          ))}
          <li className="flex min-w-0 flex-col items-start gap-2 rounded-xl border border-dashed border-line p-4 text-sm text-fg-muted">
            <span className="inline-flex items-center gap-2 font-medium text-fg">
              <Plus aria-hidden className="size-4" />
              {t("moreChannelsTitle")}
            </span>
            {t("moreChannelsBody")}
          </li>
        </ul>
      )}
      {editing && <ConfigureDialog channel={editing} onClose={() => setEditing(null)} />}
      {testing && <TestDialog channel={testing} onClose={() => setTesting(null)} />}
    </>
  );
}

function ConfigureDialog({ channel, onClose }: { channel: Channel; onClose: () => void }) {
  const t = useBT();
  const notify = useNotify();
  const save = useSaveChannel();
  const fields = CHANNEL_FIELDS[channel.id];
  const [config, setConfig] = useState<Record<string, string>>({ ...channel.config });
  const [secrets, setSecrets] = useState<Record<string, string>>({});
  const [quota, setQuota] = useState(String(channel.daily_quota));
  const [rate, setRate] = useState(String(channel.rate_per_minute));
  const [optIn, setOptIn] = useState(channel.requires_opt_in);
  const [tried, setTried] = useState(false);
  useEffect(() => save.reset(), []); // eslint-disable-line react-hooks/exhaustive-deps
  const problem = (key: string) => {
    const f = fields.find((x) => x.key === key)!;
    if (!tried) return null;
    if (f.secret) return !channel.secrets_set.includes(key) && !secrets[key]?.trim() ? t("errRequired") : null;
    const v = config[key] ?? "";
    if (!f.optional && !v.trim()) return t("errRequired");
    const p = fieldProblem(f.kind, v);
    return p ? t(`errKind_${p as "email" | "phone" | "number"}`) : null;
  };
  const quotaBad = !/^\d+$/.test(quota.trim());
  const rateBad = !/^\d+$/.test(rate.trim()) || Number(rate) < 1;
  const submit = () => {
    setTried(true);
    const bad = fields.some((f) => {
      if (f.secret) return !channel.secrets_set.includes(f.key) && !secrets[f.key]?.trim();
      const v = config[f.key] ?? "";
      return (!f.optional && !v.trim()) || !!fieldProblem(f.kind, v);
    });
    if (bad || quotaBad || rateBad) return;
    save.mutate(
      { id: channel.id, input: { config, secrets, daily_quota: Number(quota), rate_per_minute: Number(rate), requires_opt_in: optIn } },
      {
        onSuccess: (c) => {
          notify({ type: "success", header: c.status === "connected" ? t("channelConnected", { channel: t(`ch_${c.id}`) }) : t("channelSaved", { channel: t(`ch_${c.id}`) }) });
          onClose();
        },
      },
    );
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title={t("configureTitle", { channel: t(`ch_${channel.id}`) })}
      description={t(`chHelp_${channel.id}`)}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t("cancel")}
          </Button>
          <Button variant="primary" loading={save.isPending} onClick={submit}>
            {t("save")}
          </Button>
        </>
      }
    >
      <form
        className="grid gap-4 sm:grid-cols-2"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
        autoComplete="off"
      >
        {fields.map((f) => (
          <Field
            key={f.key}
            label={f.optional ? `${t(`cf_${f.key as "provider"}`)} (${t("optional")})` : t(`cf_${f.key as "provider"}`)}
            hint={f.secret ? (channel.secrets_set.includes(f.key) ? t("secretStored") : t("secretWriteOnly")) : undefined}
            error={problem(f.key)}
          >
            {f.secret ? (
              <PasswordInput autoComplete="new-password" value={secrets[f.key] ?? ""} placeholder={channel.secrets_set.includes(f.key) ? "••••••••" : ""} onChange={(e) => setSecrets({ ...secrets, [f.key]: e.target.value })} />
            ) : (
              <Input value={config[f.key] ?? ""} inputMode={f.kind === "number" ? "numeric" : undefined} onChange={(e) => setConfig({ ...config, [f.key]: e.target.value })} />
            )}
          </Field>
        ))}
        <Field label={t("dailyQuota")} hint={t("dailyQuotaHint")} error={tried && quotaBad ? t("errKind_number") : null}>
          <Input inputMode="numeric" value={quota} onChange={(e) => setQuota(e.target.value)} />
        </Field>
        <Field label={t("ratePerMinute")} hint={t("ratePerMinuteHint")} error={tried && rateBad ? t("errKind_number") : null}>
          <Input inputMode="numeric" value={rate} onChange={(e) => setRate(e.target.value)} />
        </Field>
        <div className="sm:col-span-2">
          <Toggle checked={optIn} onChange={setOptIn} disabled={channel.id === "whatsapp"} description={channel.id === "whatsapp" ? t("waOptInAlways") : undefined}>
            {t("requireOptIn")}
          </Toggle>
          <p className="mt-1 text-xs text-fg-muted">{t("requireOptInHint")}</p>
        </div>
        {save.error && (
          <div className="sm:col-span-2">
            <ErrorState error={save.error} />
          </div>
        )}
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}

function TestDialog({ channel, onClose }: { channel: Channel; onClose: () => void }) {
  const t = useBT();
  const test = useTestChannel();
  const [to, setTo] = useState(channel.last_test?.to ?? "");
  const [tried, setTried] = useState(false);
  const bad = tried && !validAddress(channel.id, to);
  return (
    <Dialog
      open
      size="sm"
      onClose={onClose}
      title={t("testTitle", { channel: t(`ch_${channel.id}`) })}
      description={t("testBody")}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t("close")}
          </Button>
          <Button
            variant="primary"
            loading={test.isPending}
            onClick={() => {
              setTried(true);
              if (validAddress(channel.id, to)) test.mutate({ id: channel.id, to });
            }}
          >
            {t("sendTest")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <Field label={t(`testTo_${channel.id}`)} error={bad ? t("errAddress") : null}>
          <Input value={to} onChange={(e) => setTo(e.target.value)} />
        </Field>
        {test.isSuccess && (
          <p role="status" className="flex items-center gap-2 text-sm text-ok">
            <CheckCircle2 aria-hidden className="size-4" />
            {t("testSent", { to, when: fmt.time(test.data.at) })}
          </p>
        )}
        {test.error && <ErrorState error={test.error} />}
      </div>
    </Dialog>
  );
}
