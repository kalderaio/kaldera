import { useNavigate } from "react-router";
import { useT } from "@openkaldera/app-sdk";
import { Container, PageHeader } from "@openkaldera/ui";
import { TopologyGraph, type TopoNode } from "@openkaldera/registry";
import { networkMessages } from "../messages";
import { WithNetwork } from "../shared/data";

/** Organisation → network → places → instruments → channels. Selecting a place or volcano opens it. */
export function TopologyPage() {
  const t = useT(networkMessages);
  const navigate = useNavigate();
  return (
    <WithNetwork>
      {({ doc }) => (
        <>
          <PageHeader title={t("topology")} description={t("topologyDescription")} />
          <Container flush>
            <div className="p-[min(1rem,var(--d-pad))]">
              <TopologyGraph
                doc={doc}
                selectedId={null}
                onSelect={(n: TopoNode) => {
                  if (doc.sites.some((s) => s.id === n.id)) navigate(`/network/sites/${encodeURIComponent(n.id)}`);
                  else if (doc.volcanoes.some((v) => v.id === n.id)) navigate(`/network/volcanoes/${encodeURIComponent(n.id)}`);
                }}
              />
            </div>
          </Container>
        </>
      )}
    </WithNetwork>
  );
}
