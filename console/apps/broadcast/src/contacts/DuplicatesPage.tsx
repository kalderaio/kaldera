import { useState } from "react";
import { Link } from "react-router";
import { clsx } from "clsx";
import { CheckCircle2, GitMerge } from "lucide-react";
import { useNotify } from "@openkaldera/app-sdk";
import { Badge, Button, EmptyState, ErrorState, errorSummary, Flashbar, Loading, PageHeader } from "@openkaldera/ui";
import { useContacts, useDismissDuplicate, useDuplicates, useMerge } from "../api/hooks";
import type { Contact, Duplicate } from "../api/schemas";
import { displayAddress } from "../model/address";
import { usePerms } from "../shared/perms";
import { Avatar } from "../shared/ui";
import { fmt, useBT } from "../text";
import { ReachIcons } from "./consent";

export function DuplicatesPage() {
  const t = useBT();
  const dups = useDuplicates();
  const contacts = useContacts();
  const failed = [dups, contacts].find((q) => q.isError);
  const byId = new Map((contacts.data ?? []).map((c) => [c.id, c]));
  return (
    <>
      <PageHeader
        title={t("duplicatesTitle")}
        description={t("duplicatesDescription")}
      />
      {failed ? (
        <ErrorState error={failed.error} onRetry={() => failed.refetch()} />
      ) : !dups.data || !contacts.data ? (
        <Loading />
      ) : dups.data.length === 0 ? (
        <EmptyState icon={CheckCircle2} tone="ok" title={t("noDuplicates")} description={t("noDuplicatesBody")} headingLevel={2} />
      ) : (
        <div className="flex flex-col gap-4">
          <Flashbar tone="info" title={t("mergeRuleTitle")}>
            {t("mergeRuleBody")}
          </Flashbar>
          <ul className="flex flex-col gap-4">
            {dups.data.map((d) => (
              <Suggestion key={d.contacts.join()} d={d} contacts={d.contacts.map((id) => byId.get(id)).filter((c): c is Contact => !!c)} />
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

function Suggestion({ d, contacts }: { d: Duplicate; contacts: Contact[] }) {
  const t = useBT();
  const perms = usePerms();
  const notify = useNotify();
  const merge = useMerge();
  const dismiss = useDismissDuplicate();
  const [primary, setPrimary] = useState(contacts[0]?.id ?? "");
  const can = perms.can("broadcast.contacts.update");
  const name = contacts[0]?.display_name ?? "";
  return (
    <li className="rounded-xl border border-line bg-surface shadow-card">
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-5 py-3">
        <h2 className="type-subheading mr-2 text-fg">{t("dupTitle", { name, count: contacts.length })}</h2>
        {d.reasons.map((r) => (
          <Badge key={r} tone="warn">
            {t(`dupReason_${r}`)}
          </Badge>
        ))}
      </div>
      <fieldset className="grid gap-3 p-4 md:grid-cols-2 xl:grid-cols-3">
        <legend className="sr-only">{t("keepWhich", { name })}</legend>
        {contacts.map((c) => (
          <label key={c.id} className={clsx("flex cursor-pointer flex-col gap-2 rounded-lg border p-3", primary === c.id ? "border-accent bg-accent-soft/50" : "border-line")}>
            <span className="flex items-center gap-3">
              <input type="radio" name={`p-${d.contacts.join()}`} checked={primary === c.id} onChange={() => setPrimary(c.id)} className="size-4 accent-accent" disabled={!can} />
              <Avatar name={c.display_name} size="sm" />
              <span className="min-w-0">
                <span className="block truncate font-medium text-fg">{c.display_name}</span>
                <span className="block truncate text-xs text-fg-muted">{[c.role, c.organisation_name].filter(Boolean).join(" · ")}</span>
              </span>
              {primary === c.id && (
                <Badge tone="info">{t("keep")}</Badge>
              )}
            </span>
            <span className="flex flex-col gap-0.5 text-xs text-fg-muted">
              {c.phones.map((p) => (
                <span key={p.number} className="font-mono">
                  {displayAddress("sms", p.number)}
                </span>
              ))}
              {c.emails.map((e) => (
                <span key={e.address}>{e.address}</span>
              ))}
              <span>{t("updatedOn", { when: fmt.date(c.updated_at) })}</span>
            </span>
            <ReachIcons contact={c} />
            <Link to={`/broadcast/contacts/${c.id}`} className="text-xs text-link hover:underline">
              {t("openContact")}
            </Link>
          </label>
        ))}
      </fieldset>
      {can && (
        <div className="flex flex-wrap justify-end gap-2 border-t border-line px-5 py-3">
          <Button
            variant="ghost"
            loading={dismiss.isPending}
            onClick={() => dismiss.mutate(d.contacts, { onSuccess: () => notify({ type: "success", header: t("dupDismissed") }), onError: (e) => notify({ type: "error", header: errorSummary(e) }) })}
          >
            {t("notDuplicates")}
          </Button>
          <Button
            variant="primary"
            loading={merge.isPending}
            onClick={() =>
              merge.mutate(
                { primary, others: d.contacts.filter((x) => x !== primary) },
                { onSuccess: (c) => notify({ type: "success", header: t("merged", { name: c.display_name }) }), onError: (e) => notify({ type: "error", header: errorSummary(e) }) },
              )
            }
          >
            <GitMerge aria-hidden className="size-4" />
            {t("mergeInto", { count: contacts.length })}
          </Button>
        </div>
      )}
    </li>
  );
}
