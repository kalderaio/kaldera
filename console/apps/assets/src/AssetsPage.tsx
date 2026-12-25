import { useMemo, useState } from "react";
import { useT, format } from "@openkaldera/app-sdk";
import { assetsMessages } from "./messages";
import { Plus, ArrowRightLeft } from "lucide-react";
import { resourceName, usePermissions } from "@openkaldera/sdk";
import { BarList, Button, Container, EmptyState, ErrorState, FilterBar, Loading, PageHeader, ProportionBar, Status, Table, TableFooter, tally, Td, TextLink, Th, type SummaryTone, type Tone } from "@openkaldera/ui";
import { lifecycleLabel, siteLocation, useCreateAnywhere, useNetwork } from "@openkaldera/registry";
import type { NetworkDocument } from "@openkaldera/registry";
import { AssetDialog, TransitionDialog } from "@openkaldera/registry";

export const LIFECYCLE_TONE: Record<string, Tone> = { in_stock: "info", installed: "ok", in_repair: "bad", decommissioned: "neutral" };

const FILTERS = ["all", "in_stock", "installed", "in_repair", "decommissioned"] as const;
const LIFECYCLES = ["installed", "in_stock", "in_repair", "decommissioned"] as const;
const SUMMARY_TONE: Record<(typeof LIFECYCLES)[number], SummaryTone> = { installed: "ok", in_stock: "info", in_repair: "bad", decommissioned: "muted" };
type Filter = (typeof FILTERS)[number];

export function AssetsPage() {
  const t = useT(assetsMessages);
  const net = useNetwork();
  if (net.isPending) return <Loading label={t("loadingAssets")} />;
  if (net.isError) return <ErrorState error={net.error} onRetry={() => net.refetch()} />;
  return <AssetsView doc={net.data} />;
}

function locationOf(doc: NetworkDocument, a: NetworkDocument["assets"][number]): string {
  if (a.site_id) return siteLocation(doc, a.site_id);
  if (a.placement.kind === "storage") return format(assetsMessages, "storeLocation", { store: a.placement.store ?? "—" });
  return "—";
}

function AssetsView({ doc }: { doc: NetworkDocument }) {
  const t = useT(assetsMessages);
  const create = useCreateAnywhere(doc, "registry.assets.create");
  const assetName = (id: string) => doc.assets.find((a) => a.id === id)?.name || resourceName("asset", id);
  const assetPerms = usePermissions(doc.assets.map((a) => assetName(a.id)), ["registry.assets.update"]);
  const canChange = (id: string) => assetPerms.can("registry.assets.update", assetName(id) ?? "");
  const anyChange = doc.assets.some((a) => canChange(a.id));
  const [filter, setFilter] = useState<Filter>("all");
  const [query, setQuery] = useState("");
  const [registering, setRegistering] = useState(false);
  const [moving, setMoving] = useState<NetworkDocument["assets"][number] | null>(null);

  const counts = useMemo(() => {
    const c: Record<string, number> = { all: doc.assets.length };
    for (const a of doc.assets) c[a.lifecycle] = (c[a.lifecycle] ?? 0) + 1;
    return c;
  }, [doc]);

  const rows = doc.assets.filter((a) => {
    const q = query.trim().toLowerCase();
    return (filter === "all" || a.lifecycle === filter) && (q === "" || `${a.asset_tag} ${a.model} ${a.serial}`.toLowerCase().includes(q));
  });

  return (
    <>
      <PageHeader
        title={t("assets")}
        description={t("equipmentTheObservatoryTracks")}
        actions={<Button variant="primary" onClick={() => setRegistering(true)} disabled={!create.can} disabledReason={create.reason}><Plus aria-hidden className="size-4" />{t("registerAsset")}</Button>}
      />
      {doc.assets.length > 0 && (
        <div className="mb-6 grid gap-6 lg:grid-cols-2">
          <Container title={t("summaryLifecycle")} description={t("summaryLifecycleHint", { inRepair: counts.in_repair ?? 0 })}>
            <ProportionBar
              label={t("summaryLifecycle")}
              items={LIFECYCLES.map((l) => ({ key: l, label: lifecycleLabel(l), count: counts[l] ?? 0, tone: SUMMARY_TONE[l] }))}
            />
          </Container>
          <Container title={t("summaryKinds")}>
            <BarList label={t("summaryKinds")} items={tally(doc.assets, (a) => a.kind).map((k) => ({ key: k.key, label: k.key.replace(/_/g, " "), count: k.count }))} />
          </Container>
        </div>
      )}
      <Container flush>
        <div role="group" aria-label={t("lifecycleState")} className="flex flex-wrap gap-1 border-b border-line px-5 pt-3">
          {FILTERS.map((f) => (
            <button
              key={f}
              type="button"
              aria-pressed={filter === f}
              onClick={() => setFilter(f)}
              className={`-mb-px flex items-center gap-2 border-b-2 px-3 pb-2.5 text-sm ${filter === f ? "border-accent font-medium text-fg" : "border-transparent text-fg-muted hover:text-fg"}`}
            >
              {f === "all" ? t("all") : lifecycleLabel(f)}
              <span className="rounded bg-surface-2 px-1.5 text-xs tabular-nums text-fg-muted">{counts[f] ?? 0}</span>
            </button>
          ))}
        </div>
        <FilterBar label={t("searchAssets")} value={query} onChange={setQuery} placeholder={t("searchByTagModel")} count={rows.length} />
        {rows.length === 0 ? (
          <EmptyState title={t("noAssetsMatch")} description={doc.assets.length === 0 ? t("registerTheFirstAsset") : t("tryAnotherStateOr")} />
        ) : (
          <>
            <Table label={t("assets")}>
              <thead>
                <tr>
                  <Th>{t("tag")}</Th>
                  <Th>{t("model")}</Th>
                  <Th>{t("kind")}</Th>
                  <Th>{t("state")}</Th>
                  <Th>{t("location")}</Th>
                  <Th>{anyChange ? t("change") : <span className="sr-only">{t("actions")}</span>}</Th>
                </tr>
              </thead>
              <tbody>
                {rows.map((a) => {
                  const meta = { tone: LIFECYCLE_TONE[a.lifecycle] ?? ("neutral" as Tone), label: lifecycleLabel(a.lifecycle) };
                  return (
                    <tr key={a.id} className="hover:bg-surface-2/60">
                      <Td mono>
                        <TextLink to={`/assets/${encodeURIComponent(a.id)}`}>
                          {a.asset_tag}
                        </TextLink>
                      </Td>
                      <Td>
                        <div className="font-medium">{a.model}</div>
                        <div className="type-caption font-mono">{a.serial}</div>
                      </Td>
                      <Td>{a.kind.replace("_", " ")}</Td>
                      <Td><Status tone={meta.tone}>{meta.label}</Status></Td>
                      <Td>{locationOf(doc, a)}</Td>
                      <Td>
                        {canChange(a.id) && a.lifecycle !== "decommissioned" && (
                          <Button size="sm" onClick={() => setMoving(a)} aria-label={t("changeStateOf", { asset_tag: a.asset_tag })}>
                            <ArrowRightLeft aria-hidden className="size-3.5" />
                            {t("change")}
                          </Button>
                        )}
                      </Td>
                    </tr>
                  );
                })}
              </tbody>
            </Table>
            <TableFooter shown={rows.length} total={doc.assets.length} noun={t("assets2")} />
          </>
        )}
      </Container>

      <AssetDialog open={registering} onClose={() => setRegistering(false)} doc={doc} />
      {moving && <TransitionDialog open onClose={() => setMoving(null)} assetId={moving.id} assetTag={moving.asset_tag} from={moving.lifecycle} doc={doc} />}
    </>
  );
}
