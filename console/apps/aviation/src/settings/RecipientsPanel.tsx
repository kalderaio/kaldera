import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Pencil, Plus, Trash2, UserPlus } from "lucide-react";
import { useNotify } from "@openkaldera/app-sdk";
import { Badge, Button, ConfirmDialog, DataTable, Dialog, FormField, IconButton, Input, Select, Textarea, Toggle, type Column } from "@openkaldera/ui";
import { useDeleteRecipient, useRecipients, useSaveRecipient } from "../api/hooks";
import { createBroadcastContact, useBroadcastContacts, type BroadcastContact } from "../api/platform";
import { RECIPIENT_KINDS, type Recipient, type RecipientInput } from "../api/schemas";
import { usePerms } from "../shared/perms";
import { useAT } from "../text";

type Link = { state: "linked" | "matched" | "none" | "unknown"; contact: BroadcastContact | null };

function linkOf(r: Recipient, contacts: BroadcastContact[] | undefined): Link {
  if (r.channel !== "email") return { state: "unknown", contact: null };
  if (!contacts) return { state: "unknown", contact: null };
  const linked = r.broadcast_contact_id ? contacts.find((c) => c.id === r.broadcast_contact_id) : undefined;
  if (linked) return { state: "linked", contact: linked };
  const match = contacts.find((c) => c.emails.some((e) => e.address.toLowerCase() === r.address.toLowerCase()));
  return match ? { state: "matched", contact: match } : { state: "none", contact: null };
}

export function RecipientsPanel({ canEdit }: { canEdit: boolean }) {
  const t = useAT();
  const notify = useNotify();
  const qc = useQueryClient();
  const perms = usePerms();
  const q = useRecipients();
  const contacts = useBroadcastContacts(true);
  const del = useDeleteRecipient();
  const save = useSaveRecipient();
  const [editing, setEditing] = useState<Recipient | "new" | null>(null);
  const [deleting, setDeleting] = useState<Recipient | null>(null);
  const [creating, setCreating] = useState<string | null>(null);

  const createContact = async (r: Recipient) => {
    setCreating(r.id);
    try {
      const c = await createBroadcastContact({ display_name: r.display_name, email: r.address, role: t(`kind_${r.kind}`) });
      const { name: _n, id, ...body } = r;
      void _n;
      await save.mutateAsync({ id, body: { ...body, broadcast_contact_id: c.id } });
      void qc.invalidateQueries({ queryKey: ["broadcast", "contacts"] });
      notify({ type: "success", header: t("contactCreated", { name: r.display_name }) });
    } catch (e) {
      notify({ type: "error", header: t("contactCreateFailed"), content: e instanceof Error ? e.message : undefined });
    } finally {
      setCreating(null);
    }
  };

  const columns = useMemo<Column<Recipient>[]>(
    () => [
      { id: "name", header: t("colRecipient"), sortValue: (r) => r.display_name, cell: (r) => <span className={r.active ? "font-medium text-fg" : "text-fg-muted line-through"}>{r.display_name}</span> },
      { id: "kind", header: t("colKind"), sortValue: (r) => r.kind, cell: (r) => t(`kind_${r.kind}`) },
      { id: "channel", header: t("colChannel"), sortValue: (r) => r.channel, cell: (r) => <Badge tone={r.channel === "aftn" ? "info" : "neutral"}>{t(`channel_${r.channel}`)}</Badge> },
      { id: "address", header: t("colAddress"), sortValue: (r) => r.address, cell: (r) => <span className="break-all font-mono text-sm">{r.address}</span> },
      {
        id: "link",
        header: t("colBroadcast"),
        cell: (r) => {
          if (r.channel !== "email") return <span className="text-xs text-fg-muted">{t("aftnStubShort")}</span>;
          if (contacts.isError) return <span className="text-xs text-fg-muted">{t("broadcastUnavailable")}</span>;
          const l = linkOf(r, contacts.data);
          if (l.state === "linked") return <Badge tone="ok">{t("linkLinked", { name: l.contact!.display_name })}</Badge>;
          if (l.state === "matched") return <Badge tone="ok">{t("linkMatched", { name: l.contact!.display_name })}</Badge>;
          if (l.state === "none")
            return canEdit && perms.can("aviation.settings.update") ? (
              <Button size="sm" onClick={() => createContact(r)} loading={creating === r.id}>
                <UserPlus aria-hidden className="size-4" />
                {t("createContact")}
              </Button>
            ) : (
              <Badge tone="warn">{t("linkNone")}</Badge>
            );
          return null;
        },
      },
      { id: "active", header: t("colActive"), sortValue: (r) => (r.active ? 1 : 0), cell: (r) => (r.active ? t("yes") : t("paused")) },
      {
        id: "actions",
        header: <span className="sr-only">{t("colActions")}</span>,
        cell: (r) =>
          canEdit && (
            <span className="flex gap-1">
              <IconButton label={t("editRecipient", { name: r.display_name })} icon={Pencil} onClick={() => setEditing(r)} />
              <IconButton label={t("deleteRecipient", { name: r.display_name })} icon={Trash2} onClick={() => setDeleting(r)} />
            </span>
          ),
      },
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [t, contacts.data, contacts.isError, canEdit, creating],
  );

  const active = (q.data ?? []).filter((r) => r.active);
  return (
    <>
      <DataTable
        label={t("recipientsTitle")}
        title={t("recipientsTitle")}
        description={t("recipientsSummary", { active: active.length, email: active.filter((r) => r.channel === "email").length, aftn: active.filter((r) => r.channel === "aftn").length })}
        items={q.data ?? []}
        columns={columns}
        trackBy={(r) => r.id}
        loading={q.isPending}
        loadingText={t("loading")}
        filterPlaceholder={t("searchRecipients")}
        filterValue={(r) => `${r.display_name} ${r.address} ${r.kind}`}
        actions={
          canEdit && (
            <Button size="sm" variant="primary" onClick={() => setEditing("new")}>
              <Plus aria-hidden className="size-4" />
              {t("addRecipient")}
            </Button>
          )
        }
        empty={<p className="px-5 py-8 text-center text-sm text-fg-muted">{t("noRecipients")}</p>}
      />
      {editing && <RecipientDialog editing={editing === "new" ? null : editing} contacts={contacts.data ?? []} onClose={() => setEditing(null)} />}
      <ConfirmDialog
        open={!!deleting}
        title={t("deleteRecipientTitle")}
        description={t("deleteRecipientBody", { name: deleting?.display_name ?? "" })}
        confirmLabel={t("delete")}
        busy={del.isPending}
        onCancel={() => setDeleting(null)}
        onConfirm={() => deleting && del.mutate(deleting.id, { onSuccess: () => (setDeleting(null), notify({ type: "success", header: t("recipientDeleted") })), onError: (e) => notify({ type: "error", header: t("actionFailed"), content: e.message }) })}
      />
    </>
  );
}

function RecipientDialog({ editing, contacts, onClose }: { editing: Recipient | null; contacts: BroadcastContact[]; onClose: () => void }) {
  const t = useAT();
  const notify = useNotify();
  const save = useSaveRecipient();
  const [v, setV] = useState<RecipientInput>(() => (editing ? { display_name: editing.display_name, kind: editing.kind, channel: editing.channel, address: editing.address, broadcast_contact_id: editing.broadcast_contact_id, active: editing.active, notes: editing.notes } : { display_name: "", kind: "vaac", channel: "email", address: "", broadcast_contact_id: null, active: true, notes: "" }));
  const set = (p: Partial<RecipientInput>) => setV((c) => ({ ...c, ...p }));
  const addrErr = !v.address ? null : v.channel === "email" ? (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.address) ? null : t("emailInvalid")) : /^[A-Z]{8}$/.test(v.address) ? null : t("aftnAddressInvalid");
  const ready = v.display_name.trim() && v.address && !addrErr;
  return (
    <Dialog
      open
      title={editing ? t("editRecipientTitle") : t("addRecipient")}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{t("cancel")}</Button>
          <Button
            variant="primary"
            loading={save.isPending}
            disabled={!ready}
            disabledReason={!ready ? t("fillRequired") : undefined}
            onClick={() =>
              save.mutate(
                { id: editing?.id ?? null, body: v },
                { onSuccess: () => (notify({ type: "success", header: t("recipientSaved") }), onClose()), onError: (e) => notify({ type: "error", header: t("saveFailed"), content: e.message }) },
              )
            }
          >
            {t("save")}
          </Button>
        </>
      }
    >
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <FormField label={t("fRecipientName")} stretch>
            <Input value={v.display_name} onChange={(e) => set({ display_name: e.target.value })} />
          </FormField>
        </div>
        <FormField label={t("colKind")} stretch>
          <Select value={v.kind} onChange={(e) => set({ kind: e.target.value as RecipientInput["kind"] })} options={RECIPIENT_KINDS.map((k) => ({ value: k, label: t(`kind_${k}`) }))} />
        </FormField>
        <FormField label={t("colChannel")} stretch>
          <Select value={v.channel} onChange={(e) => set({ channel: e.target.value as RecipientInput["channel"], address: "", broadcast_contact_id: null })} options={[{ value: "email", label: t("channel_email") }, { value: "aftn", label: t("channel_aftn") }]} />
        </FormField>
        <div className="sm:col-span-2">
          <FormField label={v.channel === "email" ? t("fEmail") : t("fAftnAddress")} description={v.channel === "aftn" ? t("aftnAddressHint") : t("emailHint")} errorText={addrErr} stretch>
            <Input value={v.address} onChange={(e) => set({ address: v.channel === "aftn" ? e.target.value.toUpperCase().trim() : e.target.value.trim() })} maxLength={v.channel === "aftn" ? 8 : 254} className={v.channel === "aftn" ? "font-mono uppercase" : ""} />
          </FormField>
        </div>
        {v.channel === "email" && (
          <div className="sm:col-span-2">
            <FormField label={t("fBroadcastContact")} description={t("broadcastContactHint")} stretch>
              <Select
                value={v.broadcast_contact_id ?? ""}
                onChange={(e) => set({ broadcast_contact_id: e.target.value || null })}
                options={[{ value: "", label: t("matchByEmail") }, ...contacts.filter((c) => c.emails.length).map((c) => ({ value: c.id, label: `${c.display_name} · ${c.emails[0]!.address}` }))]}
              />
            </FormField>
          </div>
        )}
        <div className="sm:col-span-2">
          <Toggle checked={v.active} onChange={(x) => set({ active: x })}>
            {t("recipientActive")}
          </Toggle>
        </div>
        <div className="sm:col-span-2">
          <FormField label={t("fNotes")} stretch>
            <Textarea rows={2} value={v.notes} onChange={(e) => set({ notes: e.target.value })} />
          </FormField>
        </div>
      </div>
    </Dialog>
  );
}
