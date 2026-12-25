import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { Pencil, Trash2, UserPlus, Users } from "lucide-react";
import { useNotify } from "@openkaldera/app-sdk";
import { Button, ConfirmDialog, Container, EmptyState, ErrorState, Loading, PageHeader } from "@openkaldera/ui";
import { useContacts, useDeleteOrganisation, useOrganisations } from "../api/hooks";
import { ContactForm } from "../contacts/ContactForm";
import { ReachIcons, ReachStrip } from "../contacts/consent";
import { displayAddress } from "../model/address";
import { usePerms } from "../shared/perms";
import { Avatar } from "../shared/ui";
import { useBT } from "../text";
import { OrgForm } from "./OrgForm";
import { ORG_ICON } from "./OrganisationsPage";

export function OrganisationPage() {
  const t = useBT();
  const { id = "" } = useParams();
  const perms = usePerms();
  const orgs = useOrganisations();
  const contacts = useContacts();
  const del = useDeleteOrganisation();
  const notify = useNotify();
  const navigate = useNavigate();
  const [editing, setEditing] = useState(false);
  const [adding, setAdding] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const failed = [orgs, contacts].find((x) => x.isError);
  if (failed)
    return (
      <>
        <PageHeader title={t("orgsTitle")} />
        <ErrorState error={failed.error} onRetry={() => failed.refetch()} />
      </>
    );
  if (!orgs.data || !contacts.data) return <Loading />;
  const o = orgs.data.find((x) => x.id === id);
  if (!o)
    return (
      <>
        <PageHeader title={t("orgNotFound")} />
        <EmptyState title={t("orgNotFound")} description={t("orgNotFoundBody")} headingLevel={2} />
      </>
    );
  const members = contacts.data.filter((c) => c.organisation_id === o.id).sort((a, b) => a.display_name.localeCompare(b.display_name));
  const Icon = ORG_ICON[o.type];
  return (
    <>
      <PageHeader
        title={o.display_name}
        description={[t(`org_${o.type}`), o.region].filter(Boolean).join(" · ")}
        actions={
          <>
            {perms.can("broadcast.contacts.update") && (
              <>
                <Button onClick={() => setAdding(true)}>
                  <UserPlus aria-hidden className="size-4" />
                  {t("addPerson")}
                </Button>
                <Button onClick={() => setEditing(true)}>
                  <Pencil aria-hidden className="size-4" />
                  {t("edit")}
                </Button>
              </>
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
      <div className="grid gap-6 xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <div className="flex min-w-0 flex-col gap-6">
          <Container title={t("detailsTitle")}>
            <div className="mb-4 flex items-center gap-3">
              <span className="flex size-12 items-center justify-center rounded-xl bg-surface-2">
                <Icon aria-hidden className="size-6 text-fg-muted" />
              </span>
              <span className="text-sm text-fg-muted">{t("contactsCount", { count: members.length })}</span>
            </div>
            <dl className="grid gap-3 text-sm">
              {[
                [t("fOrgPhone"), o.phone ? displayAddress("sms", o.phone) : "—"],
                [t("fOrgEmail"), o.email || "—"],
                [t("fWebsite"), o.website || "—"],
                [t("fNotes"), o.notes || "—"],
              ].map(([k, v]) => (
                <div key={k} className="grid grid-cols-[8rem_minmax(0,1fr)] gap-2">
                  <dt className="text-xs font-medium text-fg-muted">{k}</dt>
                  <dd className="break-words text-fg">{v}</dd>
                </div>
              ))}
            </dl>
          </Container>
          {members.length > 0 && (
            <Container title={t("reachTitle")}>
              <ReachStrip contacts={members} />
            </Container>
          )}
        </div>
        <Container title={t("peopleTitle")} flush>
          {members.length === 0 ? (
            <EmptyState icon={Users} title={t("noPeople")} description={t("noPeopleBody")} />
          ) : (
            <ul className="divide-y divide-line">
              {members.map((c) => (
                <li key={c.id} className="flex flex-wrap items-center gap-3 px-5 py-3">
                  <Avatar name={c.display_name} />
                  <div className="min-w-0 flex-1">
                    <Link to={`/broadcast/contacts/${c.id}`} className="font-medium text-link hover:underline">
                      {c.display_name}
                    </Link>
                    <div className="text-xs text-fg-muted">{c.role}</div>
                  </div>
                  <ReachIcons contact={c} />
                </li>
              ))}
            </ul>
          )}
        </Container>
      </div>
      <OrgForm open={editing} org={o} onClose={() => setEditing(false)} />
      <ContactForm open={adding} contact={null} defaultOrganisation={o.id} onClose={() => setAdding(false)} />
      <ConfirmDialog
        open={deleting}
        title={t("deleteOrgTitle", { name: o.display_name })}
        description={t("deleteOrgBody", { count: members.length })}
        confirmLabel={t("delete")}
        busy={del.isPending}
        error={del.error}
        onCancel={() => setDeleting(false)}
        onConfirm={() =>
          del.mutate(o.id, {
            onSuccess: () => {
              notify({ type: "success", header: t("orgDeleted", { name: o.display_name }) });
              navigate("/broadcast/organisations");
            },
          })
        }
      />
    </>
  );
}
