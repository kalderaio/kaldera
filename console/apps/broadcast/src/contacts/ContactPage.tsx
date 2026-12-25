import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { clsx } from "clsx";
import { Ban, Check, CircleUser, GitMerge, Megaphone, MessageSquareReply, Pencil, ShieldCheck, Trash2, UserPlus } from "lucide-react";
import { useNotify } from "@openkaldera/app-sdk";
import { Button, buttonClass, ConfirmDialog, Container, Dialog, EmptyState, ErrorState, Field, Loading, PageHeader, Select, Textarea } from "@openkaldera/ui";
import { useActivity, useContact, useDeleteContact, useGroups, useOrganisations, useSetConsent } from "../api/hooks";
import { CHANNEL_KINDS, CONSENT_SOURCES, type Activity, type ChannelKind, type Contact, type ConsentSource } from "../api/schemas";
import { addressFor, displayAddress, validAddress } from "../model/address";
import { isMember } from "../model/audience";
import { usePerms } from "../shared/perms";
import { CHANNEL_HUE, CHANNEL_ICON, GroupChip, RecipientStatusBadge } from "../shared/ui";
import { fmt, useBT } from "../text";
import { ContactForm } from "./ContactForm";

export function ContactPage() {
  const t = useBT();
  const { id = "" } = useParams();
  const contact = useContact(id);
  const perms = usePerms();
  const navigate = useNavigate();
  const notify = useNotify();
  const del = useDeleteContact();
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  if (contact.isPending) return <Loading />;
  if (contact.isError)
    return (
      <>
        <PageHeader title={t("contactsTitle")} />
        <ErrorState error={contact.error} onRetry={() => contact.refetch()} />
      </>
    );
  const c = contact.data;
  return (
    <>
      <PageHeader
        title={c.display_name}
        description={[c.role, c.organisation_name].filter(Boolean).join(" · ")}
        actions={
          <>
            {perms.can("broadcast.messages.create") && (
              <Link to={`/broadcast/compose?contact=${c.id}`} className={buttonClass("secondary")}>
                <Megaphone aria-hidden className="size-4" />
                {t("messageContact")}
              </Link>
            )}
            {perms.can("broadcast.contacts.update") && (
              <Button onClick={() => setEditing(true)}>
                <Pencil aria-hidden className="size-4" />
                {t("edit")}
              </Button>
            )}
            {perms.can("broadcast.contacts.delete") && (
              <Button variant="danger" onClick={() => setDeleting(true)}>
                <Trash2 aria-hidden className="size-4" />
                {t("delete")}
              </Button>
            )}
          </>
        }
      />
      <div className="grid gap-6 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        <div className="flex min-w-0 flex-col gap-6">
          <Container title={t("reachTitle")} description={t("contactReachDescription")}>
            <ul className="grid gap-3 sm:grid-cols-2">
              {CHANNEL_KINDS.map((ch) => (
                <ConsentCard key={ch} contact={c} channel={ch} />
              ))}
            </ul>
          </Container>
          <Details contact={c} />
        </div>
        <Timeline id={c.id} />
      </div>
      <ContactForm open={editing} contact={c} onClose={() => setEditing(false)} />
      <ConfirmDialog
        open={deleting}
        title={t("deleteContactTitle", { name: c.display_name })}
        description={t("deleteContactBody")}
        confirmLabel={t("delete")}
        busy={del.isPending}
        error={del.error}
        onCancel={() => setDeleting(false)}
        onConfirm={() =>
          del.mutate(c.id, {
            onSuccess: () => {
              notify({ type: "success", header: t("contactDeleted", { name: c.display_name }) });
              navigate("/broadcast/contacts");
            },
          })
        }
      />
    </>
  );
}

function ConsentCard({ contact: c, channel }: { contact: Contact; channel: ChannelKind }) {
  const t = useBT();
  const perms = usePerms();
  const [recording, setRecording] = useState<null | "opted_in" | "opted_out">(null);
  const address = addressFor(c, channel);
  const has = validAddress(channel, address);
  const consent = c.consent[channel];
  const Icon = CHANNEL_ICON[channel];
  return (
    <li className={clsx("flex min-w-0 flex-col gap-2 rounded-lg border p-3", !has ? "border-dashed border-line" : consent?.status === "opted_out" ? "border-bad/40" : "border-line")}>
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-2 text-sm font-semibold text-fg">
          <Icon aria-hidden className="size-4" style={{ color: CHANNEL_HUE[channel] }} />
          {t(`ch_${channel}`)}
        </span>
        {has &&
          (consent?.status === "opted_in" ? (
            <span className="inline-flex items-center gap-1 text-xs font-medium text-ok">
              <Check aria-hidden className="size-3.5" />
              {t("consentIn")}
            </span>
          ) : consent?.status === "opted_out" ? (
            <span className="inline-flex items-center gap-1 text-xs font-medium text-bad">
              <Ban aria-hidden className="size-3.5" />
              {t("consentOut")}
            </span>
          ) : (
            <span className="text-xs text-warn">{t("consentNone")}</span>
          ))}
      </div>
      <div className="truncate font-mono text-xs text-fg">{has ? displayAddress(channel, address) : <span className="font-sans text-fg-muted">{t("noAddressHere")}</span>}</div>
      {consent && has && <div className="text-xs text-fg-muted">{t("consentSince", { when: fmt.date(consent.at), source: t(`src_${consent.source}`) })}</div>}
      {has && perms.can("broadcast.contacts.update") && (
        <div className="flex gap-2">
          {consent?.status !== "opted_in" && (
            <Button size="sm" variant="ghost" onClick={() => setRecording("opted_in")}>
              {t("recordOptIn")}
            </Button>
          )}
          {consent?.status !== "opted_out" && (
            <Button size="sm" variant="ghost" onClick={() => setRecording("opted_out")}>
              {t("recordOptOut")}
            </Button>
          )}
        </div>
      )}
      <ConsentDialog contact={c} channel={channel} status={recording} onClose={() => setRecording(null)} />
    </li>
  );
}

function ConsentDialog({ contact, channel, status, onClose }: { contact: Contact; channel: ChannelKind; status: null | "opted_in" | "opted_out"; onClose: () => void }) {
  const t = useBT();
  const notify = useNotify();
  const set = useSetConsent();
  const [source, setSource] = useState<ConsentSource>("verbal");
  const [note, setNote] = useState("");
  return (
    <Dialog
      open={status !== null}
      onClose={onClose}
      size="sm"
      title={status === "opted_in" ? t("recordOptInTitle", { channel: t(`ch_${channel}`) }) : t("recordOptOutTitle", { channel: t(`ch_${channel}`) })}
      description={t("recordConsentBody", { name: contact.display_name })}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t("cancel")}
          </Button>
          <Button
            variant="primary"
            loading={set.isPending}
            onClick={() =>
              set.mutate(
                { id: contact.id, channel, status: status!, source, note },
                {
                  onSuccess: () => {
                    notify({ type: "success", header: t("consentRecorded") });
                    setNote("");
                    onClose();
                  },
                },
              )
            }
          >
            {t("record")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <Field label={t("fConsentSource")}>
          <Select value={source} onChange={(e) => setSource(e.target.value as ConsentSource)} options={CONSENT_SOURCES.filter((s) => !s.startsWith("keyword") && s !== "import").map((s) => ({ value: s, label: t(`src_${s}`) }))} />
        </Field>
        <Field label={t("consentNote")} hint={t("optional")}>
          <Textarea value={note} onChange={(e) => setNote(e.target.value)} rows={2} />
        </Field>
        {set.error && <ErrorState error={set.error} />}
      </div>
    </Dialog>
  );
}

function Details({ contact: c }: { contact: Contact }) {
  const t = useBT();
  const groups = useGroups();
  const orgs = useOrganisations();
  const orgMap = new Map((orgs.data ?? []).map((o) => [o.id, o]));
  const mine = (groups.data ?? []).filter((g) => isMember(c, g, orgMap));
  const row = (label: string, value: React.ReactNode) => (
    <div className="grid gap-1 py-2 sm:grid-cols-[10rem_minmax(0,1fr)]">
      <dt className="text-xs font-medium text-fg-muted">{label}</dt>
      <dd className="min-w-0 break-words text-sm text-fg">{value}</dd>
    </div>
  );
  return (
    <Container title={t("detailsTitle")}>
      <dl className="divide-y divide-line">
        {row(
          t("fOrganisation"),
          c.organisation_id ? (
            <Link className="text-link hover:underline" to={`/broadcast/organisations/${c.organisation_id}`}>
              {c.organisation_name}
            </Link>
          ) : (
            "—"
          ),
        )}
        {row(t("fRole"), c.role || "—")}
        {row(t("fRegion"), c.region || "—")}
        {row(t("fLanguage"), t(`lang_${c.language}`))}
        {row(
          t("fPhones"),
          c.phones.length ? (
            <ul>
              {c.phones.map((p) => (
                <li key={p.number}>
                  <span className="font-mono text-xs">{displayAddress("sms", p.number)}</span> <span className="text-xs text-fg-muted">{t(`pl_${p.label}`)}</span>
                </li>
              ))}
            </ul>
          ) : (
            "—"
          ),
        )}
        {row(
          t("fEmails"),
          c.emails.length ? (
            <ul>
              {c.emails.map((e) => (
                <li key={e.address}>
                  {e.address} <span className="text-xs text-fg-muted">{t(`el_${e.label}`)}</span>
                </li>
              ))}
            </ul>
          ) : (
            "—"
          ),
        )}
        {row(
          t("fGroups"),
          mine.length ? (
            <div className="flex flex-wrap gap-1">
              {mine.map((g) => (
                <Link key={g.id} to={`/broadcast/groups/${g.id}`} className="rounded-full">
                  <GroupChip name={g.display_name} colour={g.colour} dynamic={g.kind === "dynamic"} />
                </Link>
              ))}
            </div>
          ) : (
            "—"
          ),
        )}
        {row(t("fNotes"), c.notes ? <span className="whitespace-pre-line">{c.notes}</span> : "—")}
        {row(t("lastChanged"), t("atBy", { when: fmt.dateTime(c.updated_at), who: c.updated_by || t("unknownPerson") }))}
      </dl>
    </Container>
  );
}

const ACT_ICON = { created: UserPlus, updated: Pencil, consent: ShieldCheck, merged: GitMerge, message: Megaphone, reply: MessageSquareReply } as const;

function Timeline({ id }: { id: string }) {
  const t = useBT();
  const activity = useActivity(id);
  return (
    <Container title={t("activityTitle")} description={t("activityDescription")}>
      {activity.isPending ? (
        <Loading />
      ) : activity.isError ? (
        <ErrorState error={activity.error} onRetry={() => activity.refetch()} />
      ) : activity.data.length === 0 ? (
        <EmptyState icon={CircleUser} title={t("noActivity")} description={t("noActivityBody")} />
      ) : (
        <ol className="relative flex flex-col gap-4 before:absolute before:inset-y-1 before:start-[13px] before:w-px before:bg-line">
          {activity.data.map((a) => (
            <ActivityItem key={a.id} a={a} />
          ))}
        </ol>
      )}
    </Container>
  );
}

function ActivityItem({ a }: { a: Activity }) {
  const t = useBT();
  const Icon = a.kind === "message" && a.channel ? CHANNEL_ICON[a.channel] : ACT_ICON[a.kind];
  const tone = a.kind === "consent" ? (a.status === "opted_out" ? "text-bad" : "text-ok") : a.kind === "reply" ? "text-info" : "text-fg-muted";
  let body: React.ReactNode;
  switch (a.kind) {
    case "created":
      body = a.source === "import" ? t("actCreatedImport") : t("actCreated");
      break;
    case "updated":
      body = t("actUpdated", { fields: a.fields.map((f) => t(fieldKey(f))).join(", ") });
      break;
    case "merged":
      body = t("actMerged", { names: a.text });
      break;
    case "consent":
      body = t(a.status === "opted_out" ? "actOptOut" : "actOptIn", { channel: a.channel ? t(`ch_${a.channel}`) : "", source: a.source ? t(`src_${a.source as ConsentSource}`) : "" });
      break;
    case "message":
      body = (
        <span className="flex flex-wrap items-center gap-x-2">
          <Link to={`/broadcast/broadcasts/${a.broadcast_id}`} className="text-link hover:underline">
            {a.broadcast_title}
          </Link>
          {a.channel && <RecipientStatusBadge status={a.status as "sent"} channel={a.channel} />}
        </span>
      );
      break;
    case "reply":
      body = (
        <span>
          <span className="block">{t("actReply", { channel: a.channel ? t(`ch_${a.channel}`) : "" })}</span>
          <q className="mt-1 block rounded-md bg-surface-2 px-2 py-1 text-fg">{a.text}</q>
        </span>
      );
      break;
  }
  return (
    <li className="relative flex gap-3">
      <span className="z-10 flex size-7 shrink-0 items-center justify-center rounded-full border border-line bg-surface">
        <Icon aria-hidden className={clsx("size-3.5", tone)} />
      </span>
      <div className="min-w-0 flex-1 pt-0.5 text-sm text-fg">
        {body}
        <div className="mt-0.5 text-xs text-fg-muted">
          <time dateTime={a.at}>{fmt.dateTime(a.at)}</time>
          {a.actor && ` · ${a.actor}`}
        </div>
      </div>
    </li>
  );
}

const FIELD_KEYS = {
  display_name: "fName",
  organisation_id: "fOrganisation",
  role: "fRole",
  region: "fRegion",
  language: "fLanguage",
  phones: "fPhones",
  emails: "fEmails",
  whatsapp: "fWhatsApp",
  telegram: "fTelegram",
  notes: "fNotes",
  groups: "fGroups",
} as const;
const fieldKey = (f: string) => FIELD_KEYS[f as keyof typeof FIELD_KEYS] ?? "fOther";
