import { useMemo, useState } from "react";
import { Card, CardHeader, Loading, SegmentedControl, Timeline as Lanes } from "@openkaldera/ui";
import { useChanges, useTimeline } from "../api/client";
import type { ChangeSource, TwinGraph } from "../api/schemas";
import { ChangeList, sourceText } from "../changes/ChangeList";
import { useTT } from "../shared/condition";
import { lanesFor } from "../shared/lanes";
import { dataPath } from "./Overview";

/** Every change to the station from every source, and its path's condition, over the replay window. */
export function HistoryTab({ graph, id, days, at }: { graph: TwinGraph; id: string; days: number; at: string | null }) {
  const t = useTT();
  const tl = useTimeline(days);
  const end = at ?? new Date(Math.floor(Date.now() / 60_000) * 60_000).toISOString();
  const from = useMemo(() => new Date(Date.parse(end) - days * 86_400_000).toISOString(), [end, days]);
  const changes = useChanges(from, end, id);
  const [source, setSource] = useState<ChangeSource | "all">("all");
  const list = changes.data ?? [];
  const sources = [...new Set(list.map((c) => c.source))];
  const shown = source === "all" ? list : list.filter((c) => c.source === source);
  const path = dataPath(graph, id).filter((x) => x !== "platform");
  return (
    <div className="flex flex-col gap-4">
      <Card className="min-w-0">
        <CardHeader title={t("histPathTitle")} description={t("histPathDescription", { days })} />
        <div className="p-4">{tl.data ? <Lanes label={t("histPathTitle")} lanes={lanesFor(t, graph, tl.data, path)} from={Date.parse(tl.data.from)} to={Date.parse(tl.data.to) + tl.data.step_s * 1000} /> : <Loading label={t("loading")} />}</div>
      </Card>
      <Card className="min-w-0">
        <CardHeader
          title={t("histChangesTitle")}
          description={at ? t("histChangesAsOf") : t("histChangesDescription", { days })}
          actions={<SegmentedControl label={t("histSource")} value={source} onChange={setSource} options={[{ value: "all" as const, label: t("filterAll"), count: list.length }, ...sources.map((s) => ({ value: s, label: sourceText(t, s), count: list.filter((c) => c.source === s).length }))]} />}
        />
        <ChangeList graph={graph} changes={shown} loading={changes.isPending} />
      </Card>
    </div>
  );
}
