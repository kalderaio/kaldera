import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { LineChart, MoreVertical, Pencil, Plus, Trash2 } from "lucide-react";
import { useNotify } from "@openkaldera/app-sdk";
import { useChosenVolcano, useVolcanoList, VOLCANO_PARAM, VolcanoMissing } from "@openkaldera/registry";
import { Badge, buttonClass, ConfirmDialog, EmptyState, ErrorState, Loading, Menu, PageHeader, When, type MenuItem } from "@openkaldera/ui";
import { useBoards, useDeleteBoard, type Board } from "../api/boards";
import { useZone } from "../api/data";
import { sourceOf } from "../api/sources";
import { SeriesKey } from "../board/Lane";
import { allSeries, type Spec } from "../model/spec";
import { BUILT_IN } from "../model/templates";
import { dayText, useCT } from "../text";

const SHOWN = 5;

export function BoardsPage() {
  const t = useCT();
  const { volcanoes, pending } = useVolcanoList();
  const { volcano, missing } = useChosenVolcano(volcanoes);
  const q = useBoards(volcano?.id ?? "");
  const [gone, setGone] = useState<Board | null>(null);
  const templates = q.data?.filter((b) => b.kind === "template") ?? [];
  const boards = q.data?.filter((b) => b.kind === "board") ?? [];
  const at = (path: string, more: Record<string, string> = {}) => `/correlate/${path}?${new URLSearchParams({ ...(volcano ? { [VOLCANO_PARAM]: volcano.id } : {}), ...more })}`;
  const body = () => {
    if (pending) return <Loading label={t("loading")} />;
    if (missing) return <VolcanoMissing volcano={missing} app={t("appName")} />;
    if (!volcano) return <EmptyState title={t("noVolcanoTitle")} description={t("noVolcanoBody")} headingLevel={2} />;
    return (
      <>
        <section aria-labelledby="correlate-boards" className="flex flex-col gap-3">
          <Heading id="correlate-boards" title={t("boards")} body={t("boardsBody")} />
          {q.isPending && <Loading label={t("loading")} />}
          {q.isError && <ErrorState error={q.error} onRetry={() => q.refetch()} />}
          {q.data && !boards.length && <EmptyState icon={LineChart} title={t("noBoards")} description={t("noBoardsBody")} />}
          {boards.length > 0 && (
            <ul className="divide-y divide-line rounded-xl border border-line bg-surface">
              {boards.map((b) => (
                <li key={b.id} className="flex items-center gap-3 px-4 py-2.5">
                  <div className="min-w-0 flex-1">
                    <Link to={at(`boards/${b.id}`)} className="font-medium text-link hover:underline">{b.title}</Link>
                    {b.description && <p className="truncate text-sm text-fg-muted">{b.description}</p>}
                    <p className="text-xs text-fg-muted"><Size spec={b.spec} /></p>
                  </div>
                  <div className="hidden text-end text-xs text-fg-muted sm:block">
                    <div>{b.updated_by}</div>
                    <When at={b.updated_at} />
                  </div>
                  <span className="flex w-20 shrink-0 justify-end"><Badge>{t(b.shared ? "shared" : "private")}</Badge></span>
                  <span className="flex w-8 shrink-0 justify-end"><BoardMenu board={b} open={at(`boards/${b.id}`)} onDelete={() => setGone(b)} /></span>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section aria-labelledby="correlate-templates" className="flex flex-col gap-3">
          <Heading id="correlate-templates" title={t("templates")} body={t("templatesBody")} />
          <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
            <li className="relative flex min-h-40 flex-col items-center justify-center gap-1 rounded-xl border border-dashed border-control p-4 text-center hover:bg-surface-2">
              <Plus aria-hidden className="size-5 text-fg-muted" />
              <Link to={at("new")} className="font-medium text-link after:absolute after:inset-0">{t("emptyBoard")}</Link>
              <p className="text-sm text-fg-muted">{t("emptyBoardBody")}</p>
            </li>
            {templates.map((b) => (
              <TemplateCard key={b.id} title={b.title} body={b.description} spec={b.spec} to={at("new", { template: b.id })} badge={t(b.shared ? "shared" : "private")} menu={<BoardMenu board={b} open={at(`boards/${b.id}`)} onDelete={() => setGone(b)} />} />
            ))}
            {BUILT_IN.map((b) => (
              <TemplateCard key={b.id} title={t(b.title)} body={t(b.body)} spec={b.spec} to={at("new", { template: b.id })} badge={t("builtIn")} />
            ))}
          </ul>
        </section>
      </>
    );
  };
  return (
    <div className="flex flex-col gap-[var(--d-gap-l)]">
      <PageHeader title={t("appName")} description={t("appDescription")} />
      {body()}
      {gone && <Delete board={gone} onClose={() => setGone(null)} />}
    </div>
  );
}

const Heading = ({ id, title, body }: { id: string; title: string; body: string }) => (
  <div>
    <h2 id={id} className="font-semibold text-fg">{title}</h2>
    <p className="text-sm text-fg-muted">{body}</p>
  </div>
);

function Size({ spec }: { spec: Spec }) {
  const t = useCT();
  const { volcano } = useChosenVolcano(useVolcanoList().volcanoes);
  const { zone } = useZone(volcano?.id ?? "");
  const { kind, days, from, to } = spec.range;
  const n = spec.lanes.length;
  if (kind === "last") return t("boardCount", { n, days: days ?? 90 });
  return t("boardFixed", { n, from: dayText(Date.parse(from!) / 1000, zone), to: dayText(Date.parse(to!) / 1000 - 1, zone) });
}

/** A template by what its lanes hold, not by curves that would look like data. */
function TemplateCard({ title, body, spec, to, badge, menu }: { title: string; body: string; spec: Spec; to: string; badge: string; menu?: React.ReactNode }) {
  const t = useCT();
  const series = allSeries(spec);
  return (
    <li className="relative flex min-h-40 flex-col gap-2 rounded-xl border border-line bg-surface p-4 hover:border-control">
      <div className="flex items-start gap-2">
        <Link to={to} aria-label={t("useTemplate", { title })} className="min-w-0 flex-1 break-words font-medium text-link after:absolute after:inset-0">{title}</Link>
        <Badge>{badge}</Badge>
        {menu && <span className="relative z-1">{menu}</span>}
      </div>
      {body && <p className="text-sm text-fg-muted">{body}</p>}
      <ul className="mt-auto flex flex-wrap gap-x-3 gap-y-1 text-xs text-fg">
        {series.slice(0, SHOWN).map((s) => (
          <li key={s.id} className="flex items-center gap-1.5"><SeriesKey series={s} />{t(sourceOf(s.source)?.label ?? "unknownSource")}</li>
        ))}
        {series.length > SHOWN && <li className="text-fg-muted">{t("moreTargets", { n: series.length - SHOWN })}</li>}
      </ul>
      <p className="text-xs text-fg-muted"><Size spec={spec} /></p>
    </li>
  );
}

function BoardMenu({ board: b, open, onDelete }: { board: Board; open: string; onDelete: () => void }) {
  const t = useCT();
  const navigate = useNavigate();
  if (b.kind === "board" && !b.can_edit) return null;
  const items: MenuItem[] = [
    { key: "open", label: t(b.kind === "template" ? "editTemplate" : "open"), icon: b.kind === "template" ? Pencil : LineChart, onSelect: () => navigate(open) },
    ...(b.can_edit ? [{ key: "delete", label: t("delete"), icon: Trash2, danger: true, rule: true, onSelect: onDelete }] : []),
  ];
  return <Menu label={t("moreFor", { title: b.title })} items={items} className={buttonClass("ghost", "sm", true)}><MoreVertical aria-hidden className="size-4" /></Menu>;
}

function Delete({ board, onClose }: { board: Board; onClose: () => void }) {
  const t = useCT();
  const notify = useNotify();
  const del = useDeleteBoard();
  return (
    <ConfirmDialog
      open title={t("deleteTitle", { title: board.title })} description={t("deleteBody")} confirmLabel={t("delete")} cancelLabel={t("cancel")} busy={del.isPending} error={del.error} onCancel={onClose}
      onConfirm={() => del.mutate(board.id, { onSuccess: () => { onClose(); notify({ type: "success", header: t("deleted", { title: board.title }) }); } })}
    />
  );
}
