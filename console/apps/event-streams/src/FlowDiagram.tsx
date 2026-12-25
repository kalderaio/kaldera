import type { EventStreams } from "@openkaldera/sdk";
import { Pipeline, StatusLegend, type Freshness, type PipelineLink, type PipelineNode } from "@openkaldera/ui";
import { consumerState, flow, groupState, KNOWN_TOPICS, topicState } from "./model";
import { useStreamText } from "./text";
import type { Selection } from "./selection";

/** Writers → topics → consumers, each line coloured by the state of what is at its end. */
export function FlowDiagram({ v, onSelect }: { v: EventStreams; onSelect: (s: Selection) => void }) {
  const x = useStreamText();
  const { t } = x;
  const f = flow(v);
  const topics = new Map(v.topics.map((tp) => [tp.name, tp]));
  const groups = new Map(v.groups.map((g) => [g.id, g]));

  const nodes: PipelineNode[] = f.nodes.map((n) => {
    if (n.kind === "writer") {
      const written = v.topics.filter((tp) => KNOWN_TOPICS[tp.name]?.writer === n.ref).length;
      return { id: n.id, column: 0, label: x.service(n.ref), sublabel: t("nodeWriter", { count: written }), status: "ok" };
    }
    if (n.kind === "topic") {
      const tp = topics.get(n.ref)!;
      return {
        id: n.id,
        column: 1,
        label: tp.name,
        sublabel: t("nodeTopic", { rate: x.rate(tp.rate), partitions: tp.partitions }),
        status: topicState(tp).status,
        onActivate: () => onSelect({ kind: "topic", id: tp.name }),
      };
    }
    if (n.kind === "group") {
      const g = groups.get(n.ref)!;
      return {
        id: n.id,
        column: 2,
        label: g.id,
        sublabel: t("nodeGroup", { state: g.state || "—", members: g.members }),
        status: groupState(g),
        onActivate: () => onSelect({ kind: "group", id: g.id }),
      };
    }
    return { id: n.id, column: 2, label: x.service(n.ref), sublabel: t("nodeReader"), status: "unknown" };
  });

  const links: PipelineLink[] = f.links.map((l) => {
    const tp = topics.get(l.topic)!;
    if (!l.group) {
      // Writer → topic, or a reader outside a group: the topic's state; a reader's is not measured. The rate is on
      // the topic node, so a writer's line is labelled only when the topic needs attention.
      if (l.to.startsWith("r:")) return { from: l.from, to: l.to, status: "unknown" };
      const s = topicState(tp);
      return { from: l.from, to: l.to, status: s.status, label: s.issue ? t(`link_${s.issue}`) : undefined };
    }
    const g = groups.get(l.group)!;
    const c = g.topics.find((ct) => ct.topic === l.topic)!;
    const s = consumerState(g, c);
    const label =
      s.issue === "noMembers" ? t("linkNoMembers") : s.issue === "stalled" ? t("linkStalled") : s.status === "late" ? t("linkBehind", { behind: x.behind(c.lag_seconds) }) : undefined;
    return { from: l.from, to: l.to, status: s.status, label };
  });

  const legend: { status: Freshness; text: string }[] = [
    { status: "ok", text: t("legendOk") },
    { status: "late", text: t("legendLate") },
    { status: "stopped", text: t("legendStopped") },
    { status: "unknown", text: t("legendUnknown") },
  ];

  return (
    <>
      <Pipeline label={t("flowTitle")} columns={[t("columnWriters"), t("columnTopics"), t("columnConsumers")]} nodes={nodes} links={links} nodeWidth={220} />
      <div className="mt-[var(--d-gap-s)]">
        <StatusLegend label={t("legend")} items={legend} />
      </div>
    </>
  );
}
