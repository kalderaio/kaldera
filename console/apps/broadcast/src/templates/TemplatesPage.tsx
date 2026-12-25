import { Link, useSearchParams } from "react-router";
import { clsx } from "clsx";
import { FileText, Plus } from "lucide-react";
import { buttonClass, EmptyState, ErrorState, Loading, PageHeader, Pager, Select, usePaged } from "@openkaldera/ui";
import { useTemplates } from "../api/hooks";
import { CHANNEL_KINDS, PURPOSES, TEMPLATE_STATUSES, type Template, type TemplateStatus } from "../api/schemas";
import { hasChannel } from "../model/template";
import { CELL, HEAD, ListPanel, SearchBox, ShownCount, StageFilter } from "../shared/list";
import { usePerms } from "../shared/perms";
import { ChannelIcons, PriorityBadge } from "../shared/ui";
import { fmt, useBT } from "../text";
import { PURPOSE_ICON, TemplateStatusBadge, WaApprovalChip } from "./parts";

export function TemplatesPage() {
  const t = useBT();
  const perms = usePerms();
  const templates = useTemplates();
  const [params, setParams] = useSearchParams();
  const status = (params.get("status") ?? "") as TemplateStatus | "";
  const purpose = params.get("purpose") ?? "";
  const q = params.get("q") ?? "";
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
  const list = all.filter((x) => (!status || x.status === status) && (!purpose || x.purpose === purpose) && (!q.trim() || x.display_name.toLowerCase().includes(q.trim().toLowerCase()))).sort((a, b) => a.display_name.localeCompare(b.display_name));
  const { rows, pager } = usePaged(list, `${status}|${purpose}|${q}`);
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
        <ListPanel
          label={t("templatesTitle")}
          stages={
            <StageFilter
              label={t("templatesByStatus")}
              all={all.length}
              value={status}
              onChange={(v) => set("status", v)}
              stages={TEMPLATE_STATUSES.map((s) => ({ key: s, label: t(`ts_${s}`), count: all.filter((x) => x.status === s).length, tone: s === "in_review" ? "warn" : s === "rejected" ? "bad" : undefined }))}
            />
          }
          filters={
            <>
              <SearchBox label={t("searchTemplates")} value={q} onChange={(v) => set("q", v)} />
              <Select width="auto" aria-label={t("purpose")} value={purpose} onChange={(e) => set("purpose", e.target.value)} options={[{ value: "", label: t("anyPurpose") }, ...PURPOSES.map((p) => ({ value: p, label: t(`pu_${p}`) }))]} />
              <ShownCount shown={list.length} total={all.length} />
            </>
          }
        >
          {list.length === 0 ? (
            <EmptyState icon={FileText} title={t("noTemplates")} description={t("noTemplatesBody")} headingLevel={2} />
          ) : (
            <div className="relative overflow-x-auto">
              <table aria-label={t("templatesTitle")} className="w-full border-collapse text-sm">
                <thead>
                  <tr>
                    <th scope="col" className={HEAD}>{t("fTemplate")}</th>
                    <th scope="col" className={HEAD}>{t("statusLabel")}</th>
                    <th scope="col" className={clsx(HEAD, "max-lg:hidden")}>{t("defaultPriority")}</th>
                    <th scope="col" className={clsx(HEAD, "max-md:hidden")}>{t("colCoverage")}</th>
                    <th scope="col" className={clsx(HEAD, "max-md:hidden")}>{t("colWaApproval")}</th>
                    <th scope="col" className={clsx(HEAD, "max-xl:hidden")}>{t("colUpdated")}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((x) => (
                    <TemplateRow key={x.id} tpl={x} />
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {list.length > 0 && <Pager {...pager} noun={t("templatesNoun")} />}
        </ListPanel>
      )}
    </>
  );
}

function TemplateRow({ tpl }: { tpl: Template }) {
  const t = useBT();
  const Icon = PURPOSE_ICON[tpl.purpose];
  const wa = tpl.variants.filter((v) => hasChannel(v, "whatsapp"));
  return (
    <tr className="hover:bg-surface-2/60">
      <th scope="row" className={clsx(CELL, "min-w-52")}>
        <div className="flex items-center gap-3">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-surface-2">
            <Icon aria-hidden className="size-4 text-fg-muted" />
          </span>
          <div className="min-w-0">
            <Link to={`/broadcast/templates/${tpl.id}`} className="font-medium text-link hover:underline">
              {tpl.display_name}
            </Link>
            <div className="text-xs text-fg-muted">
              {t(`pu_${tpl.purpose}`)} · {t("versionN", { n: tpl.version })}
            </div>
          </div>
        </div>
      </th>
      <td className={clsx(CELL, "whitespace-nowrap")}><TemplateStatusBadge status={tpl.status} /></td>
      <td className={clsx(CELL, "max-lg:hidden")}><PriorityBadge priority={tpl.priority} /></td>
      <td className={clsx(CELL, "max-md:hidden")}>
        <ul aria-label={t("coverageOf", { name: tpl.display_name })} className="flex flex-col gap-1">
          {tpl.variants.map((v) => (
            <li key={v.language} className="flex items-center gap-2">
              <span className="w-6 text-xs font-semibold text-fg-muted">{t(`langShort_${v.language}`)}</span>
              <ChannelIcons channels={CHANNEL_KINDS.filter((ch) => hasChannel(v, ch))} />
            </li>
          ))}
        </ul>
      </td>
      <td className={clsx(CELL, "max-md:hidden")}>
        {wa.length === 0 ? (
          <span className="text-xs text-fg-muted">{t("notWritten")}</span>
        ) : (
          <span className="flex flex-col items-start gap-1">
            {wa.map((v) => (
              <WaApprovalChip key={v.language} status={v.whatsapp_approval} language={v.language} />
            ))}
          </span>
        )}
      </td>
      <td className={clsx(CELL, "whitespace-nowrap tabular-nums text-fg-muted max-xl:hidden")}>{fmt.date(tpl.updated_at)}</td>
    </tr>
  );
}
