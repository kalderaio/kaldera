import { Link, useParams } from "react-router";
import { ArrowLeft, Printer } from "lucide-react";
import { Button, ErrorState, Loading, PageHeader } from "@openkaldera/ui";
import { useDeliveries, useNotice } from "../api/hooks";
import { ap } from "../shared/paths";
import { fmt, useAT } from "../text";
import { useReasonText } from "./StatusBadge";

/** The notice on paper: the bulletin as sent, who issued it, and where it went. */
export function PrintPage() {
  const t = useAT();
  const { id = "" } = useParams();
  const q = useNotice(id);
  const d = useDeliveries(id, false);
  const reason = useReasonText();
  if (q.isPending) return <Loading label={t("loading")} />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => q.refetch()} />;
  const n = q.data;
  return (
    <div className="mx-auto max-w-3xl">
      <div className="print:hidden">
        <PageHeader
          title={t("printTitle", { number: n.number ?? "—" })}
          breadcrumbs={
            <Link to={ap(`notices/${n.id}`)} className="inline-flex items-center gap-1 text-link hover:underline">
              <ArrowLeft aria-hidden className="size-3.5" />
              {t("backToNotice")}
            </Link>
          }
          actions={
            <Button variant="primary" onClick={() => window.print()}>
              <Printer aria-hidden className="size-4" />
              {t("print")}
            </Button>
          }
        />
      </div>
      <article className="rounded-xl border border-line bg-surface p-8 text-fg print:border-0 print:p-0 print:shadow-none">
        <header className="mb-6 border-b border-line pb-4">
          <p className="text-xs uppercase tracking-wider text-fg-muted">{n.svo}</p>
          <h2 className="type-title">{n.subject}</h2>
          {n.status_indicator && <p className="mt-1 font-semibold text-warn">{t("indicatorBanner", { indicator: n.status_indicator })}</p>}
        </header>
        <pre className="whitespace-pre-wrap break-words font-mono text-sm leading-6">{n.text ?? t("noTextYet")}</pre>
        <dl className="mt-6 grid grid-cols-2 gap-x-6 gap-y-1 border-t border-line pt-4 text-sm">
          <dt className="text-fg-muted">{t("fIssued")}</dt>
          <dd>{n.issued_at ? `${fmt.utc(n.issued_at)} UTC` : t("notIssued")}</dd>
          <dt className="text-fg-muted">{t("draftedBy")}</dt>
          <dd>{n.created_by || "—"}</dd>
          <dt className="text-fg-muted">{t("approvedBy")}</dt>
          <dd>{n.approved_by || "—"}</dd>
          <dt className="text-fg-muted">{t("sentBy")}</dt>
          <dd>{n.sent_by || "—"}</dd>
        </dl>
        {(d.data ?? []).length > 0 && (
          <section className="mt-6 border-t border-line pt-4">
            <h3 className="type-subheading mb-2">{t("deliveriesTitle")}</h3>
            <table className="w-full text-sm">
              <thead>
                <tr className="text-start text-xs text-fg-muted">
                  <th className="py-1 text-start font-medium">{t("colRecipient")}</th>
                  <th className="py-1 text-start font-medium">{t("colChannel")}</th>
                  <th className="py-1 text-start font-medium">{t("colStatus")}</th>
                </tr>
              </thead>
              <tbody>
                {d.data!.map((x) => (
                  <tr key={x.recipient_id} className="border-t border-line align-top">
                    <td className="py-1.5 pe-2">
                      {x.recipient_name}
                      <span className="block break-all text-xs text-fg-muted">{x.address}</span>
                    </td>
                    <td className="py-1.5 pe-2">{t(`channel_${x.channel}`)}</td>
                    <td className="py-1.5">
                      {x.channel === "aftn" && x.status === "sent" ? t("dstatus_accepted") : t(`dstatus_${x.status}`)}
                      {x.reason && <span className="block text-xs text-fg-muted">{reason(x.reason)}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        )}
      </article>
    </div>
  );
}
