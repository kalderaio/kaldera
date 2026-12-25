import { useState } from "react";
import { useNavigate } from "react-router";
import { clsx } from "clsx";
import { AlertTriangle, CheckCircle2, Info, Send, ShieldCheck, XCircle } from "lucide-react";
import { useNotify } from "@openkaldera/app-sdk";
import { Button, ConfirmDialog, Container, ErrorState, Field, Input, Loading, Select } from "@openkaldera/ui";
import { useBroadcastAction, useChannels, useSettings, useTestBroadcast } from "../api/hooks";
import { TIMEZONES, type AudiencePreview, type Broadcast, type BroadcastInput, type ChannelKind, type Template } from "../api/schemas";
import { validAddress } from "../model/address";
import { blocking, needsApproval, sendChecks, type Check } from "../model/checks";
import { epochToZoned, zonedToEpoch } from "../model/time";
import { usePerms } from "../shared/perms";
import { ChannelName, PriorityBadge } from "../shared/ui";
import { fmt, useBT, type BT } from "../text";

export function checkText(t: BT, c: Check): string {
  const ch = c.channel ? t(`ch_${c.channel}`) : "";
  const lang = c.language ? t(`lang_${c.language}`) : "";
  const v = c.values ?? {};
  switch (c.code) {
    case "quiet_hours_hold":
      return t("chk_quiet_hours_hold", { until: fmt.dateTime(String(v.until)) });
    case "over_quota":
      return t("chk_over_quota", { channel: ch, needed: Number(v.needed), remaining: Number(v.remaining) });
    case "missing_variable":
      return t("chk_missing_variable", { variable: String(v.variable) });
    case "unreachable":
    case "missing_language":
      return t(`chk_${c.code}`, { count: Number(v.count), language: lang });
    default:
      return t(`chk_${c.code}`, { channel: ch, language: lang });
  }
}

const ICON = { error: XCircle, warning: AlertTriangle, info: Info } as const;
const TONE = { error: "text-bad", warning: "text-warn", info: "text-info" } as const;

export function ReviewStep({
  draft,
  onChange,
  preview,
  template,
  persist,
  existing,
  dirty,
}: {
  draft: BroadcastInput;
  onChange: (d: BroadcastInput) => void;
  preview: AudiencePreview | null;
  template: Template | null;
  persist: (quiet?: boolean) => Promise<string | null>;
  existing: Broadcast | undefined;
  dirty: boolean;
}) {
  const t = useBT();
  const perms = usePerms();
  const notify = useNotify();
  const navigate = useNavigate();
  const settings = useSettings();
  const channels = useChannels();
  const action = useBroadcastAction();
  const [confirm, setConfirm] = useState(false);
  if (!settings.data || !channels.data) return settings.isError || channels.isError ? <ErrorState error={settings.error ?? channels.error} /> : <Loading />;
  const now = Date.now();
  const checks = sendChecks(draft, { preview, channels: channels.data, template, settings: settings.data, now });
  const errors = blocking(checks);
  const approval = needsApproval(draft.priority, settings.data);
  const approved = existing?.status === "approved" && !dirty;
  const submitErrors = errors.filter((e) => e.code !== "over_quota");
  const scheduled = draft.scheduled_at !== null;
  const tz = draft.timezone;
  const when = draft.scheduled_at ? epochToZoned(Date.parse(draft.scheduled_at), tz) : epochToZoned(now + 3600_000, tz);
  const setWhen = (date: string, time: string) => onChange({ ...draft, scheduled_at: new Date(zonedToEpoch(date, time, tz)).toISOString() });

  const run = async (a: "submit" | "send") => {
    const id = await persist(true);
    if (!id) return;
    // Saving a new draft moves the composer to its own address, which mounts it again: the outcome is awaited
    // rather than left to callbacks of a component that may be gone.
    try {
      await action.mutateAsync({ id, action: a });
    } catch (e) {
      notify({ type: "error", header: e instanceof Error ? e.message : String(e) });
      return;
    }
    setConfirm(false);
    notify({ type: "success", header: a === "submit" ? t("submittedForApproval") : scheduled ? t("broadcastScheduled") : t("broadcastSending") });
    navigate(`/broadcast/broadcasts/${id}`);
  };

  const reason = (list: Check[]) => (list.length ? checkText(t, list[0]!) : undefined);
  const sendReason = !perms.can("broadcast.messages.send") ? perms.reason("broadcast.messages.send") : reason(errors);
  const cost = Object.values(preview?.channels ?? {}).reduce((n, r) => n + (r?.cost ?? 0), 0);

  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
      <div className="flex min-w-0 flex-col gap-6">
        <Container title={t("reviewMatrix")} description={t("reviewMatrixHint")} flush>
          <div className="overflow-x-auto">
            <table aria-label={t("reviewMatrix")} className="w-full border-collapse text-sm">
              <thead>
                <tr className="text-xs text-fg-muted">
                  {["colChannel", "colReach", "colLeftOut", "colMessages", "colQuota", "colCostCol"].map((k, i) => (
                    <th key={k} scope="col" className={clsx("border-b border-line px-4 py-2.5 font-semibold", i === 0 ? "text-start" : "text-end")}>
                      {t(k as "colChannel")}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {draft.channels.map((c: ChannelKind) => {
                  const r = preview?.channels[c];
                  const over = r && !scheduled && r.messages > r.quota_remaining;
                  const ch = channels.data.find((x) => x.id === c);
                  return (
                    <tr key={c}>
                      <th scope="row" className="border-b border-line px-4 py-2.5 text-start font-normal">
                        <ChannelName channel={c} />
                      </th>
                      <td className="border-b border-line px-4 py-2.5 text-end tabular-nums font-semibold text-fg">{r ? fmt.num(r.reachable) : "—"}</td>
                      <td className="border-b border-line px-4 py-2.5 text-end tabular-nums text-fg-muted" title={r ? `${t("ex_no_address")} ${r.no_address} · ${t("ex_opted_out")} ${r.opted_out} · ${t("ex_no_opt_in")} ${r.no_opt_in} · ${t("ex_suppressed")} ${r.suppressed}` : undefined}>
                        {r ? fmt.num(r.no_address + r.opted_out + r.no_opt_in + r.suppressed) : "—"}
                      </td>
                      <td className="border-b border-line px-4 py-2.5 text-end tabular-nums">{r ? fmt.num(r.messages) : "—"}</td>
                      <td className={clsx("border-b border-line px-4 py-2.5 text-end tabular-nums", over ? "font-semibold text-bad" : "text-fg-muted")}>{r ? fmt.num(r.quota_remaining) : "—"}</td>
                      <td className="border-b border-line px-4 py-2.5 text-end tabular-nums">{r && ch ? (r.cost ? fmt.money(r.cost, ch.currency) : t("free")) : "—"}</td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr className="font-semibold">
                  <th scope="row" className="px-4 py-2.5 text-start">
                    {t("total")}
                  </th>
                  <td className="px-4 py-2.5 text-end tabular-nums">{preview ? fmt.num(preview.recipients) : "—"}</td>
                  <td />
                  <td className="px-4 py-2.5 text-end tabular-nums">{preview ? fmt.num(Object.values(preview.channels).reduce((n, r) => n + (r?.messages ?? 0), 0)) : "—"}</td>
                  <td />
                  <td className="px-4 py-2.5 text-end tabular-nums">{cost ? fmt.money(cost, preview?.currency || "IDR") : t("free")}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </Container>
        <Container title={t("checksTitle")}>
          {checks.length === 0 ? (
            <p className="flex items-center gap-2 text-sm text-ok">
              <CheckCircle2 aria-hidden className="size-4" />
              {t("checksClear")}
            </p>
          ) : (
            <ul className="flex flex-col gap-2">
              {checks.map((c, i) => {
                const Icon = ICON[c.level];
                return (
                  <li key={i} className="flex items-start gap-2 text-sm text-fg">
                    <Icon aria-hidden className={clsx("mt-0.5 size-4 shrink-0", TONE[c.level])} />
                    <span>{checkText(t, c)}</span>
                  </li>
                );
              })}
            </ul>
          )}
        </Container>
      </div>
      <div className="flex min-w-0 flex-col gap-6">
        <Container title={t("whenTitle")}>
          <fieldset className="flex flex-col gap-3">
            <legend className="sr-only">{t("whenTitle")}</legend>
            <label className="flex items-center gap-2 text-sm text-fg">
              <input type="radio" name="when" className="size-4 accent-accent" checked={!scheduled} onChange={() => onChange({ ...draft, scheduled_at: null })} />
              {t("sendNow")}
            </label>
            <label className="flex items-center gap-2 text-sm text-fg">
              <input type="radio" name="when" className="size-4 accent-accent" checked={scheduled} onChange={() => setWhen(when.date, when.time)} />
              {t("scheduleFor")}
            </label>
            {scheduled && (
              <div className="grid gap-2 ps-6 sm:grid-cols-3">
                <Field label={t("date")}>
                  <Input type="date" value={when.date} onChange={(e) => e.target.value && setWhen(e.target.value, when.time)} />
                </Field>
                <Field label={t("time")}>
                  <Input type="time" value={when.time} onChange={(e) => e.target.value && setWhen(when.date, e.target.value)} />
                </Field>
                <Field label={t("timezone")}>
                  <Select
                    value={tz}
                    onChange={(e) => {
                      const z = e.target.value;
                      onChange({ ...draft, timezone: z, scheduled_at: new Date(zonedToEpoch(when.date, when.time, z)).toISOString() });
                    }}
                    options={TIMEZONES.map((z) => ({ value: z, label: t(`tz_${z.replace("/", "_") as "UTC"}`) }))}
                  />
                </Field>
              </div>
            )}
          </fieldset>
        </Container>
        <TestSend persist={persist} draft={draft} />
        <section aria-label={t("finish")} className="flex flex-col gap-3 rounded-xl border border-line bg-surface p-5 shadow-card">
          <div className="flex items-center gap-2">
            <PriorityBadge priority={draft.priority} size="md" />
            <span className="text-sm text-fg-muted">{approval ? (approved ? t("approvedBy", { who: existing!.review?.by ?? "" }) : t("needsApprovalNote")) : t("noApprovalNote")}</span>
          </div>
          {approval && !approved ? (
            <Button
              variant="primary"
              size="lg"
              loading={action.isPending}
              disabled={!!submitErrors.length || !perms.can("broadcast.messages.create")}
              disabledReason={!perms.can("broadcast.messages.create") ? perms.reason("broadcast.messages.create") : reason(submitErrors)}
              onClick={() => run("submit")}
            >
              <ShieldCheck aria-hidden className="size-5" />
              {existing?.status === "pending_approval" && !dirty ? t("awaitingApproval") : t("submitForApproval")}
            </Button>
          ) : (
            <Button variant="primary" size="lg" disabled={!!sendReason} disabledReason={sendReason} onClick={() => setConfirm(true)}>
              <Send aria-hidden className="size-5" />
              {scheduled ? t("scheduleButton") : t("sendButton", { count: preview?.recipients ?? 0 })}
            </Button>
          )}
        </section>
      </div>
      <ConfirmDialog
        open={confirm}
        tone={draft.priority === "emergency" ? "destructive" : "primary"}
        title={scheduled ? t("confirmScheduleTitle", { when: fmt.dateTime(draft.scheduled_at!) }) : t("confirmSendTitle", { count: preview?.recipients ?? 0 })}
        description={t("confirmSendBody", { contacts: preview?.contacts ?? 0, channels: draft.channels.map((c) => t(`ch_${c}`)).join(", ") })}
        confirmLabel={scheduled ? t("scheduleButton") : t("sendNow")}
        busy={action.isPending}
        error={action.error}
        onCancel={() => setConfirm(false)}
        onConfirm={() => run("send")}
      />
    </div>
  );
}

function TestSend({ persist, draft }: { persist: (quiet?: boolean) => Promise<string | null>; draft: BroadcastInput }) {
  const t = useBT();
  const test = useTestBroadcast();
  const notify = useNotify();
  const [channel, setChannel] = useState<ChannelKind | "">("");
  const [to, setTo] = useState("");
  const ch = (channel || draft.channels[0]) as ChannelKind | undefined;
  if (!ch) return null;
  const bad = to.trim() !== "" && !validAddress(ch, to);
  return (
    <Container title={t("testToSelf")} description={t("testToSelfHint")}>
      <div className="grid gap-3 sm:grid-cols-[10rem_minmax(0,1fr)]">
        <Field label={t("colChannel")}>
          <Select value={ch} onChange={(e) => setChannel(e.target.value as ChannelKind)} options={draft.channels.map((c) => ({ value: c, label: t(`ch_${c}`) }))} />
        </Field>
        <Field label={t(`testTo_${ch}`)} error={bad ? t("errAddress") : null}>
          <Input value={to} onChange={(e) => setTo(e.target.value)} />
        </Field>
      </div>
      <Button
        className="mt-3"
        size="sm"
        loading={test.isPending}
        disabled={!to.trim() || bad}
        onClick={async () => {
          const id = await persist(true);
          if (!id) return;
          test.mutate({ id, channel: ch, to }, { onSuccess: () => notify({ type: "success", header: t("testSent", { to, when: fmt.time(Date.now()) }) }), onError: (e) => notify({ type: "error", header: e.message }) });
        }}
      >
        {t("sendTest")}
      </Button>
    </Container>
  );
}
