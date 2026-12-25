import { useEffect, useState } from "react";
import { useSearchParams } from "react-router";
import { Plus, ShieldOff, Trash2 } from "lucide-react";
import { useNotify } from "@openkaldera/app-sdk";
import { Button, Checkbox, ConfirmDialog, Container, Dialog, EmptyState, ErrorState, Field, IconButton, Input, Loading, PageHeader, Select, tabId, Tabs, Textarea, Toggle } from "@openkaldera/ui";
import { useAddSuppression, useRemoveSuppression, useSaveSettings, useSettings, useSuppressions } from "../api/hooks";
import { CHANNEL_KINDS, PRIORITIES, SUPPRESSION_REASONS, TIMEZONES, type ChannelKind, type Settings, type Suppression } from "../api/schemas";
import { displayAddress, validAddress } from "../model/address";
import { overridesQuietHours } from "../model/time";
import { usePerms } from "../shared/perms";
import { ChannelName, PriorityBadge } from "../shared/ui";
import { fmt, useBT } from "../text";

const TABS = ["rules", "blocked"] as const;
type Tab = (typeof TABS)[number];

export function SettingsPage() {
  const t = useBT();
  const settings = useSettings();
  const [params, setParams] = useSearchParams();
  const tab: Tab = TABS.find((x) => x === params.get("tab")) ?? "rules";
  const setTab = (x: Tab) => setParams((p) => { p.set("tab", x); return p; }, { replace: true });
  return (
    <>
      <PageHeader title={t("settingsTitle")} description={t("settingsDescription")} />
      {settings.isPending ? (
        <Loading />
      ) : settings.isError ? (
        <ErrorState error={settings.error} onRetry={() => settings.refetch()} />
      ) : (
        <>
          <Tabs label={t("settingsTitle")} panelId="policy" value={tab} onChange={setTab} tabs={[{ id: "rules", label: t("tabRules") }, { id: "blocked", label: t("suppressionTitle") }]} />
          <div role="tabpanel" id="policy" aria-labelledby={tabId("policy", tab)} className="mt-5">
            {/* Stays mounted, so unsaved rules survive a look at the other tab. */}
            <div hidden={tab !== "rules"}>
              <Policy settings={settings.data} />
            </div>
            {tab === "blocked" && <Suppressions />}
          </div>
        </>
      )}
    </>
  );
}

const mins = (s: string) => {
  const [h, m] = s.split(":").map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
};

/** The day as a bar from midnight to midnight, quiet hours shaded. */
function QuietBar({ start, end, enabled }: { start: string; end: string; enabled: boolean }) {
  const t = useBT();
  const s = (mins(start) / 1440) * 100;
  const e = (mins(end) / 1440) * 100;
  const spans = !enabled ? [] : s <= e ? [[s, e - s]] : [[s, 100 - s], [0, e]];
  return (
    <div className="flex flex-col gap-1">
      <div role="img" aria-label={enabled ? t("quietBar", { start, end }) : t("quietOff")} className="relative h-6 overflow-hidden rounded-md bg-ok-soft">
        {spans.map(([l, w], i) => (
          <span key={i} className="absolute inset-y-0 bg-accent/60" style={{ left: `${l}%`, width: `${w}%` }} />
        ))}
      </div>
      <div aria-hidden className="flex justify-between text-xs tabular-nums text-fg-muted">
        {["00", "06", "12", "18", "24"].map((h) => (
          <span key={h}>{h}</span>
        ))}
      </div>
    </div>
  );
}

function Policy({ settings }: { settings: Settings }) {
  const t = useBT();
  const perms = usePerms();
  const notify = useNotify();
  const save = useSaveSettings();
  const [d, setD] = useState(settings);
  const [stop, setStop] = useState(settings.stop_keywords.join(", "));
  const [ack, setAck] = useState(settings.ack_keywords.join(", "));
  useEffect(() => {
    setD(settings);
    setStop(settings.stop_keywords.join(", "));
    setAck(settings.ack_keywords.join(", "));
  }, [settings]);
  const can = perms.can("broadcast.channels.update");
  const words = (s: string) => s.split(/[,\s]+/).map((w) => w.trim().toUpperCase()).filter(Boolean);
  const next: Settings = { ...d, stop_keywords: words(stop), ack_keywords: words(ack) };
  const dirty = JSON.stringify(next) !== JSON.stringify(settings);
  const stopEmpty = words(stop).length === 0;
  const retentionBad = !(d.retention_days >= 30 && d.retention_days <= 3650);
  return (
    <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
      <div className="flex min-w-0 flex-col gap-5">
      <Container title={t("quietTitle")} description={t("quietDescription")}>
        <div className="flex flex-col gap-4">
          <Toggle checked={d.quiet_hours.enabled} disabled={!can} onChange={(v) => setD({ ...d, quiet_hours: { ...d.quiet_hours, enabled: v } })}>
            {t("quietEnabled")}
          </Toggle>
          <QuietBar start={d.quiet_hours.start} end={d.quiet_hours.end} enabled={d.quiet_hours.enabled} />
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label={t("quietFrom")}>
              <Input type="time" value={d.quiet_hours.start} disabled={!can || !d.quiet_hours.enabled} onChange={(e) => setD({ ...d, quiet_hours: { ...d.quiet_hours, start: e.target.value } })} />
            </Field>
            <Field label={t("quietUntil")}>
              <Input type="time" value={d.quiet_hours.end} disabled={!can || !d.quiet_hours.enabled} onChange={(e) => setD({ ...d, quiet_hours: { ...d.quiet_hours, end: e.target.value } })} />
            </Field>
            <Field label={t("timezone")}>
              <Select value={d.quiet_hours.timezone} disabled={!can} onChange={(e) => setD({ ...d, quiet_hours: { ...d.quiet_hours, timezone: e.target.value } })} options={TIMEZONES.map((z) => ({ value: z, label: t(`tz_${z.replace("/", "_") as "UTC"}`) }))} />
            </Field>
          </div>
          <ul className="flex flex-col gap-1.5 text-sm">
            {PRIORITIES.map((p) => (
              <li key={p} className="flex items-center gap-3">
                <span className="w-28 shrink-0">
                  <PriorityBadge priority={p} />
                </span>
                <span className="text-fg-muted">{overridesQuietHours(p) ? t("quietOverride") : t("quietWaits")}</span>
              </li>
            ))}
          </ul>
        </div>
      </Container>
      <Container title={t("retentionTitle")} description={t("retentionDescription")}>
        <Field label={t("retentionDays")} hint={t("retentionHint")} error={retentionBad ? t("errRetention") : null}>
          <Input inputMode="numeric" value={String(d.retention_days)} readOnly={!can} onChange={(e) => setD({ ...d, retention_days: Number(e.target.value.replace(/\D/g, "")) || 0 })} />
        </Field>
      </Container>
      </div>
      <div className="flex min-w-0 flex-col gap-5">
      <Container title={t("approvalTitle")} description={t("approvalDescription")}>
        <div className="flex flex-col gap-4">
          <fieldset className="grid grid-cols-2 gap-2">
            <legend className="mb-1 text-sm font-semibold text-fg">{t("approvalNeededFor")}</legend>
            {PRIORITIES.map((p) => (
              <Checkbox key={p} disabled={!can} checked={d.approval_priorities.includes(p)} onChange={(v) => setD({ ...d, approval_priorities: v ? [...d.approval_priorities, p] : d.approval_priorities.filter((x) => x !== p) })}>
                {t(`pr_${p}`)}
              </Checkbox>
            ))}
          </fieldset>
          {!d.approval_priorities.includes("emergency") && <p className="text-xs text-warn">{t("approvalEmergencyNote")}</p>}
          <Field label={t("defaultTimezone")}>
            <Select value={d.default_timezone} disabled={!can} onChange={(e) => setD({ ...d, default_timezone: e.target.value })} options={TIMEZONES.map((z) => ({ value: z, label: t(`tz_${z.replace("/", "_") as "UTC"}`) }))} />
          </Field>
        </div>
      </Container>
      <Container title={t("keywordsTitle")} description={t("keywordsDescription")}>
        <div className="flex flex-col gap-4">
          <Field label={t("stopKeywords")} hint={t("stopKeywordsHint")} error={stopEmpty ? t("errStopEmpty") : null}>
            <Input value={stop} readOnly={!can} onChange={(e) => setStop(e.target.value)} />
          </Field>
          <Field label={t("ackKeywords")} hint={t("ackKeywordsHint")}>
            <Input value={ack} readOnly={!can} onChange={(e) => setAck(e.target.value)} />
          </Field>
        </div>
      </Container>
      </div>
      {can && (
        <div className="flex flex-wrap items-center justify-end gap-3 xl:col-span-2">
          {save.error && <ErrorState error={save.error} />}
          {dirty && (
            <Button variant="ghost" onClick={() => (setD(settings), setStop(settings.stop_keywords.join(", ")), setAck(settings.ack_keywords.join(", ")))}>
              {t("discard")}
            </Button>
          )}
          <Button variant="primary" disabled={!dirty || stopEmpty || retentionBad} loading={save.isPending} onClick={() => save.mutate(next, { onSuccess: () => notify({ type: "success", header: t("policySaved") }) })}>
            {t("saveChanges")}
          </Button>
        </div>
      )}
    </div>
  );
}

function Suppressions() {
  const t = useBT();
  const perms = usePerms();
  const list = useSuppressions();
  const notify = useNotify();
  const remove = useRemoveSuppression();
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<Suppression | null>(null);
  const can = perms.can("broadcast.contacts.update");
  return (
    <Container
      title={t("suppressionTitle")}
      description={t("suppressionDescription")}
      flush
      actions={
        can && (
          <Button onClick={() => setAdding(true)}>
            <Plus aria-hidden className="size-4" />
            {t("suppressAddress")}
          </Button>
        )
      }
    >
      {list.isPending ? (
        <Loading />
      ) : list.isError ? (
        <ErrorState error={list.error} onRetry={() => list.refetch()} />
      ) : list.data.length === 0 ? (
        <EmptyState icon={ShieldOff} title={t("noSuppressions")} description={t("noSuppressionsBody")} />
      ) : (
        <div className="overflow-x-auto">
          <table aria-label={t("suppressionTitle")} className="w-full border-collapse text-sm">
            <thead>
              <tr className="text-xs text-fg-muted">
                {["colChannel", "colAddress", "colReason", "colAdded"].map((k) => (
                  <th key={k} scope="col" className="border-b border-line px-5 py-2.5 text-start font-semibold">
                    {t(k as "colChannel")}
                  </th>
                ))}
                {can && (
                  <th scope="col" className="border-b border-line px-5 py-2.5">
                    <span className="sr-only">{t("actions")}</span>
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {list.data.map((s) => (
                <tr key={s.id}>
                  <td className="border-b border-line px-5 py-2.5">
                    <ChannelName channel={s.channel} />
                  </td>
                  <td className="border-b border-line px-5 py-2.5 font-mono text-xs">{displayAddress(s.channel, s.address)}</td>
                  <td className="border-b border-line px-5 py-2.5">
                    <span className="text-fg">{t(`sr_${s.reason}`)}</span>
                    {s.note && <span className="block text-xs text-fg-muted">{s.note}</span>}
                  </td>
                  <td className="border-b border-line px-5 py-2.5 text-xs text-fg-muted">{t("atBy", { when: fmt.date(s.created_at), who: s.created_by })}</td>
                  {can && (
                    <td className="border-b border-line px-5 py-2.5 text-end">
                      <IconButton label={t("unsuppress", { address: s.address })} icon={Trash2} onClick={() => setRemoving(s)} />
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <AddSuppression open={adding} onClose={() => setAdding(false)} />
      <ConfirmDialog
        open={removing !== null}
        title={t("unsuppressTitle")}
        description={t("unsuppressBody", { address: removing?.address ?? "" })}
        confirmLabel={t("remove")}
        busy={remove.isPending}
        error={remove.error}
        onCancel={() => setRemoving(null)}
        onConfirm={() => remove.mutate(removing!.id, { onSuccess: () => (setRemoving(null), notify({ type: "success", header: t("unsuppressed") })) })}
      />
    </Container>
  );
}

function AddSuppression({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useBT();
  const add = useAddSuppression();
  const notify = useNotify();
  const [channel, setChannel] = useState<ChannelKind>("email");
  const [address, setAddress] = useState("");
  const [reason, setReason] = useState<string>("manual");
  const [note, setNote] = useState("");
  const [tried, setTried] = useState(false);
  const bad = tried && !validAddress(channel, address);
  const close = () => {
    setAddress("");
    setNote("");
    setTried(false);
    add.reset();
    onClose();
  };
  return (
    <Dialog
      open={open}
      onClose={close}
      title={t("suppressAddress")}
      description={t("suppressBody")}
      footer={
        <>
          <Button variant="ghost" onClick={close}>
            {t("cancel")}
          </Button>
          <Button
            variant="primary"
            loading={add.isPending}
            onClick={() => {
              setTried(true);
              if (!validAddress(channel, address)) return;
              add.mutate({ channel, address, reason, note }, { onSuccess: () => (notify({ type: "success", header: t("suppressed") }), close()) });
            }}
          >
            {t("suppressAddress")}
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={t("colChannel")}>
          <Select value={channel} onChange={(e) => setChannel(e.target.value as ChannelKind)} options={CHANNEL_KINDS.map((c) => ({ value: c, label: t(`ch_${c}`) }))} />
        </Field>
        <Field label={t("colReason")}>
          <Select value={reason} onChange={(e) => setReason(e.target.value)} options={SUPPRESSION_REASONS.map((r) => ({ value: r, label: t(`sr_${r}`) }))} />
        </Field>
        <div className="sm:col-span-2">
          <Field label={t("colAddress")} error={bad ? t("errAddress") : null}>
            <Input value={address} onChange={(e) => setAddress(e.target.value)} />
          </Field>
        </div>
        <div className="sm:col-span-2">
          <Field label={t("consentNote")} hint={t("optional")}>
            <Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
          </Field>
        </div>
        {add.error && (
          <div className="sm:col-span-2">
            <ErrorState error={add.error} />
          </div>
        )}
      </div>
    </Dialog>
  );
}
