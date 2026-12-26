import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { ExternalLink } from "lucide-react";
import { useNotify, useShell, zoneOf } from "@openkaldera/app-sdk";
import { Checkbox, EmptyState, Input, Loading, Select, Textarea, Field } from "@openkaldera/ui";
import { createDraft, useBroadcastGroups, useBroadcastTemplates, type BroadcastGroup, type BroadcastTemplate } from "../api/broadcast";
import { lk, useRecordWarning } from "../api/client";
import type { Alarm, DownstreamPoint, FlowEvent, River } from "../api/schemas";
import { buildDraft, pickTemplate } from "../model/warning";
import { FormDialog } from "../shared/FormDialog";
import { useLaharPermissions, useLT } from "../shared/frame";
import { alarmLabel } from "../shared/ui";

/**
 * "Send lahar warning": a Broadcast draft from the river's lahar template, with the area, the places downstream
 * and the recipient groups filled in. It opens in Broadcast's composer, where it is checked, approved and sent.
 */
export function WarnDialog({ open, onClose, river, alarm, points, event, volcano }: { open: boolean; onClose: () => void; river: River; alarm: Alarm; points: DownstreamPoint[]; event: FlowEvent | null; volcano: string }) {
  const templates = useBroadcastTemplates(open);
  const groups = useBroadcastGroups(open);
  if (!open) return null;
  return (
    <FormDialogBody
      key={`${river.id}-${templates.data ? 1 : 0}-${groups.data ? 1 : 0}`}
      onClose={onClose}
      river={river}
      alarm={alarm}
      points={points}
      event={event}
      volcano={volcano}
      loading={templates.isPending || groups.isPending}
      error={templates.error ?? groups.error}
      templates={templates.data ?? []}
      groups={groups.data ?? []}
    />
  );
}

function FormDialogBody({
  onClose, river, alarm, points, event, volcano, loading, error, templates, groups,
}: {
  onClose: () => void;
  river: River;
  alarm: Alarm;
  points: DownstreamPoint[];
  event: FlowEvent | null;
  volcano: string;
  loading: boolean;
  error: unknown;
  templates: BroadcastTemplate[];
  groups: BroadcastGroup[];
}) {
  const t = useLT();
  const notify = useNotify();
  const shell = useShell();
  const qc = useQueryClient();
  const perms = useLaharPermissions();
  const record = useRecordWarning();
  const approved = templates.filter((x) => x.status === "approved");
  const initial = pickTemplate(templates, river.warning.template_id);
  const [tplId, setTplId] = useState(initial?.id ?? "");
  const [chosen, setChosen] = useState<string[]>(river.warning.group_ids.filter((g) => groups.some((x) => x.id === g)));
  const [area, setArea] = useState(river.warning.area || river.display_name);
  const [title, setTitle] = useState(t("warnTitleDefault", { river: river.display_name, state: alarmLabel(t, alarm.state) }));
  const [instruction, setInstruction] = useState(t(alarm.state === "flow" ? "warnInstructionFlow" : "warnInstructionWatch", { river: river.display_name }));
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);
  const tpl = approved.find((x) => x.id === tplId) ?? null;
  // The people warned read the volcano's clock, whatever zone this screen shows.
  const zone = zoneOf("volcano");
  const draft = useMemo(
    () =>
      tpl
        ? buildDraft(tpl, { river: river.display_name, volcano, state: alarm.state, area, points, event, groups: chosen, now: new Date(), timeZone: zone, title, instruction })
        : null,
    [tpl, river, volcano, alarm.state, area, points, event, chosen, title, instruction, zone],
  );
  const preview = draft && tpl ? (tpl.variants[0]?.whatsapp_body || tpl.variants[0]?.sms_body || tpl.variants[0]?.email_body || "").replace(/\{\{\s*(\w+)\s*\}\}/g, (m, k: string) => draft.variables[k] ?? m) : "";
  const recipients = groups.filter((g) => chosen.includes(g.id)).reduce((s, g) => s + g.member_count, 0);

  const submit = async () => {
    if (!draft) return;
    setBusy(true);
    setFailure(null);
    try {
      const b = await createDraft(draft);
      if (perms.can("lahar.warnings.record")) await record.mutateAsync({ river: river.id, broadcast_id: b.id, title: b.title });
      void qc.invalidateQueries({ queryKey: ["broadcast"] });
      void qc.invalidateQueries({ queryKey: lk.all });
      notify({ type: "success", header: t("warnDrafted"), content: t("warnDraftedBody") });
      onClose();
      shell.navigate(`/broadcast/compose/${encodeURIComponent(b.id)}`);
    } catch (e) {
      setFailure(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <FormDialog open title={t("warnTitle", { river: river.display_name })} description={t("warnDescription")} submitLabel={t("warnSubmit")} submitIcon={<ExternalLink aria-hidden className="size-4" />} pending={busy} error={failure ?? error} onClose={onClose} onSubmit={submit} disabled={!draft}>
      {loading ? (
        <Loading label={t("warnLoading")} />
      ) : approved.length === 0 ? (
        <EmptyState title={t("warnNoTemplates")} description={t("warnNoTemplatesBody")} headingLevel={3} />
      ) : (
        <>
          <Field label={t("warnTemplate")} hint={river.warning.template_id && river.warning.template_id !== tplId ? t("warnTemplateMissing") : t("warnTemplateHint")}>
            <Select value={tplId} onChange={(e) => setTplId(e.target.value)} options={approved.map((x) => ({ value: x.id, label: x.display_name }))} />
          </Field>
          <Field label={t("warnTitleField")}>
            <Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={200} />
          </Field>
          <Field label={t("warnArea")} hint={t("warnAreaHint")}>
            <Input value={area} onChange={(e) => setArea(e.target.value)} maxLength={300} />
          </Field>
          {(alarm.state === "flow" || alarm.state === "warning") && (
            <Field label={t("warnInstruction")}>
              <Textarea rows={2} value={instruction} onChange={(e) => setInstruction(e.target.value)} maxLength={1000} />
            </Field>
          )}
          <fieldset className="flex flex-col gap-1.5">
            <legend className="mb-1 text-xs font-medium text-fg">{t("warnGroups")}</legend>
            <div className="grid gap-1 sm:grid-cols-2">
              {groups.map((g) => (
                <Checkbox key={g.id} checked={chosen.includes(g.id)} onChange={(on) => setChosen(on ? [...chosen, g.id] : chosen.filter((x) => x !== g.id))}>
                  {g.display_name} <span className="text-fg-muted">({g.member_count})</span>
                </Checkbox>
              ))}
            </div>
            <span className="text-xs text-fg-muted">{t("warnRecipients", { n: recipients })}</span>
          </fieldset>
          {preview && (
            <div>
              <div className="mb-1 text-xs font-medium text-fg">{t("warnPreview")}</div>
              <p className="whitespace-pre-wrap rounded-md border border-line bg-surface-2 px-3 py-2 text-sm text-fg">{preview}</p>
              <p className="mt-1 text-xs text-fg-muted">{t("warnPriority", { priority: draft?.priority ?? "" })}</p>
            </div>
          )}
        </>
      )}
    </FormDialog>
  );
}
