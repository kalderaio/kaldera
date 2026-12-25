import { Link, useSearchParams } from "react-router";
import { clsx } from "clsx";
import { FileText, Plus } from "lucide-react";
import { buttonClass, EmptyState, ErrorState, Loading, PageHeader, Select } from "@openkaldera/ui";
import { useTemplates } from "../api/hooks";
import { CHANNEL_KINDS, PURPOSES, TEMPLATE_STATUSES, type Template, type TemplateStatus } from "../api/schemas";
import { hasChannel } from "../model/template";
import { usePerms } from "../shared/perms";
import { CHANNEL_HUE, CHANNEL_ICON, PriorityBadge } from "../shared/ui";
import { fmt, useBT } from "../text";
import { PURPOSE_ICON, TemplateStatusBadge, WaApprovalChip } from "./parts";

export function TemplatesPage() {
  const t = useBT();
  const perms = usePerms();
  const templates = useTemplates();
  const [params, setParams] = useSearchParams();
  const status = (params.get("status") ?? "") as TemplateStatus | "";
  const purpose = params.get("purpose") ?? "";
  const set = (k: string, v: string) =>
    setParams(
      (p) => {
        const n = new URLSearchParams(p);
        if (v) n.set(k, v);
        else n.delete(k);
        return n;
      },
      { replace: true },
    );
  const all = templates.data ?? [];
  const list = all.filter((x) => (!status || x.status === status) && (!purpose || x.purpose === purpose)).sort((a, b) => a.display_name.localeCompare(b.display_name));
  return (
    <>
      <PageHeader
        title={t("templatesTitle")}
        description={t("templatesDescription")}
        actions={
          perms.can("broadcast.templates.update") && (
            <Link to="/broadcast/templates/new" className={buttonClass("primary")}>
              <Plus aria-hidden className="size-4" />
              {t("newTemplate")}
            </Link>
          )
        }
      />
      {templates.isPending ? (
        <Loading />
      ) : templates.isError ? (
        <ErrorState error={templates.error} onRetry={() => templates.refetch()} />
      ) : (
        <div className="flex flex-col gap-6">
          <ul aria-label={t("templatesByStatus")} className="grid grid-cols-2 gap-3 md:grid-cols-4">
            {TEMPLATE_STATUSES.map((s) => {
              const n = all.filter((x) => x.status === s).length;
              const on = status === s;
              return (
                <li key={s}>
                  <button
                    type="button"
                    aria-pressed={on}
                    onClick={() => set("status", on ? "" : s)}
                    className={clsx("flex w-full flex-col gap-1 rounded-xl border p-3 text-start shadow-card", on ? "border-accent bg-accent-soft" : "border-line bg-surface hover:bg-surface-2")}
                  >
                    <TemplateStatusBadge status={s} />
                    <span className="type-figure text-2xl text-fg">{fmt.num(n)}</span>
                  </button>
                </li>
              );
            })}
          </ul>
          <div className="flex flex-wrap items-center gap-3">
            <Select width="auto" aria-label={t("purpose")} value={purpose} onChange={(e) => set("purpose", e.target.value)} options={[{ value: "", label: t("anyPurpose") }, ...PURPOSES.map((p) => ({ value: p, label: t(`pu_${p}`) }))]} />
            <span className="text-sm text-fg-muted">{t("pageOf", { shown: list.length, total: all.length })}</span>
          </div>
          {list.length === 0 ? (
            <EmptyState icon={FileText} title={t("noTemplates")} description={t("noTemplatesBody")} headingLevel={2} />
          ) : (
            <ul className="grid gap-4 md:grid-cols-2 2xl:grid-cols-3">
              {list.map((x) => (
                <TemplateCard key={x.id} tpl={x} />
              ))}
            </ul>
          )}
        </div>
      )}
    </>
  );
}

function TemplateCard({ tpl }: { tpl: Template }) {
  const t = useBT();
  const Icon = PURPOSE_ICON[tpl.purpose];
  return (
    <li className="flex min-w-0 flex-col gap-3 rounded-xl border border-line bg-surface p-4 shadow-card">
      <div className="flex items-start gap-3">
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-surface-2">
          <Icon aria-hidden className="size-4 text-fg-muted" />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="type-subheading">
            <Link to={`/broadcast/templates/${tpl.id}`} className="text-link hover:underline">
              {tpl.display_name}
            </Link>
          </h2>
          <p className="text-xs text-fg-muted">
            {t(`pu_${tpl.purpose}`)} · {t("versionN", { n: tpl.version })} · {fmt.date(tpl.updated_at)}
          </p>
        </div>
        <TemplateStatusBadge status={tpl.status} />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <PriorityBadge priority={tpl.priority} />
        {tpl.variants.map((v) => (
          <span key={v.language} className="rounded border border-line px-1.5 py-0.5 text-xs font-semibold uppercase text-fg-muted">
            {t(`langShort_${v.language}`)}
          </span>
        ))}
      </div>
      <table className="w-full text-xs" aria-label={t("coverageOf", { name: tpl.display_name })}>
        <tbody>
          {CHANNEL_KINDS.map((ch) => {
            const Icon2 = CHANNEL_ICON[ch];
            const langs = tpl.variants.filter((v) => hasChannel(v, ch));
            return (
              <tr key={ch} className="border-t border-line first:border-t-0">
                <th scope="row" className="py-1.5 pe-2 text-start font-normal text-fg">
                  <span className="inline-flex items-center gap-1.5">
                    <Icon2 aria-hidden className="size-3.5" style={{ color: CHANNEL_HUE[ch] }} />
                    {t(`ch_${ch}`)}
                  </span>
                </th>
                <td className="py-1.5 text-end">
                  {langs.length === 0 ? (
                    <span className="text-fg-subtle">{t("notWritten")}</span>
                  ) : ch === "whatsapp" ? (
                    <span className="inline-flex flex-wrap justify-end gap-1">
                      {langs.map((v) => (
                        <WaApprovalChip key={v.language} status={v.whatsapp_approval} language={v.language} />
                      ))}
                    </span>
                  ) : (
                    <span className="text-fg-muted">{langs.map((v) => t(`langShort_${v.language}`)).join(" · ")}</span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {tpl.variables.length > 0 && (
        <p className="truncate font-mono text-xs text-fg-muted" title={tpl.variables.join(", ")}>
          {tpl.variables.map((v) => `{{${v}}}`).join(" ")}
        </p>
      )}
    </li>
  );
}
