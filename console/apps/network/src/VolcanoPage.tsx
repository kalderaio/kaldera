import { Link, useNavigate, useParams } from "react-router";
import { useT } from "@openkaldera/app-sdk";
import { Container, EmptyState, ErrorState, Loading, PageHeader } from "@openkaldera/ui";
import { KIND_LABEL, LocationPanel, siteLabel, useNetwork } from "@openkaldera/registry";
import { networkMessages } from "./messages";

/** A volcano: where it is, and the places that monitor it. */
export function VolcanoPage() {
  const t = useT(networkMessages);
  const { id = "" } = useParams();
  const net = useNetwork();
  const navigate = useNavigate();
  if (net.isPending) return <Loading label={t("loadingSite")} />;
  if (net.isError) return <ErrorState error={net.error} onRetry={() => net.refetch()} />;
  const doc = net.data;
  const v = doc.volcanoes.find((x) => x.id === id);
  if (!v) {
    return (
      <EmptyState
        headingLevel={1}
        title={t("volcanoNotFound")}
        description={t("siteNotFoundBody")}
        action={
          <Link to="/network" className="text-sm font-medium text-link hover:underline">
            {t("backToNetwork")}
          </Link>
        }
      />
    );
  }
  const watchers = doc.sites.filter((s) => s.kind !== "room" && s.monitors?.includes(v.id)).sort((a, b) => a.kind.localeCompare(b.kind) || siteLabel(a).localeCompare(siteLabel(b)));
  return (
    <>
      <PageHeader title={v.display_name} description={t("volcanoDescription", { type: v.type ?? "", gvp: v.gvp_number ?? "—" })} />
      <LocationPanel doc={doc} target={{ type: "volcano", id: v.id }} name={v.display_name} onSelect={(x) => x !== v.id && navigate(`/network/sites/${encodeURIComponent(x)}`)} />
      <div className="mt-[var(--d-gap-l)]">
        <Container title={t("monitoredBy")} description={t("monitoredByDescription", { count: watchers.length })}>
          <ul className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
            {watchers.map((s) => (
              <li key={s.id}>
                <Link to={`/network/sites/${encodeURIComponent(s.id)}`} className="flex items-baseline gap-2 rounded-md p-2 text-sm hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-accent">
                  <span className="font-medium text-link">{siteLabel(s)}</span>
                  <span className="text-xs text-fg-muted">{KIND_LABEL[s.kind]}</span>
                </Link>
              </li>
            ))}
          </ul>
        </Container>
      </div>
    </>
  );
}
