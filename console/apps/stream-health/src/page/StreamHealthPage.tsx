/** Stream health. Each part is bounded, so many incidents do not make a long page. */
import { useState } from "react";
import { useSearchParams } from "react-router";
import { useT } from "@openkaldera/app-sdk";
import { useHealth, useQc } from "@openkaldera/sdk";
import { ageSeconds, Container, ErrorState, Loading, PageHeader, shortDuration, useNow, Verdict } from "@openkaldera/ui";
import { linkedSid, linkedWindow } from "../deepLink";
import { History } from "../history/History";
import { OpenIncidents } from "../incidents/OpenIncidents";
import { FaultLadder } from "../ladder/FaultLadder";
import { StreamMatrix } from "../matrix/StreamMatrix";
import { streamHealthMessages } from "../messages";
import { flagCounts, streamFlags, verdict } from "../model";
import { layerName } from "../shared/labels";
import { StreamDetail } from "../stream/StreamDetail";
import { StreamList } from "../stream/StreamList";

export function StreamHealthPage() {
  const t = useT(streamHealthMessages);
  const health = useHealth();
  const qc = useQc();
  const now = useNow();
  const [layer, setLayer] = useState<string | null>(null);
  const [params, setParams] = useSearchParams();
  const select = (sid: string | null) => {
    const p = new URLSearchParams(params);
    if (sid) p.set("sid", sid);
    else p.delete("sid");
    p.delete("start");
    p.delete("end");
    setParams(p, { replace: true });
  };

  if (health.isPending) return <Loading label={t("loading")} />;
  if (health.isError) return <ErrorState error={health.error} onRetry={() => health.refetch()} />;
  const r = health.data;
  const at = Date.parse(r.at) || now;
  const v = verdict(r, at);
  const headline =
    v.status === "unknown"
      ? t("verdictUnknown")
      : v.stopped > 0
        ? t("verdictStopped", { stopped: v.stopped, total: v.total })
        : v.late > 0
          ? t("verdictLate", { late: v.late })
          : r.open.length > 0
            ? t("verdictIncidents", { open: r.open.length })
            : t("verdictOk", { total: v.total });
  const c = flagCounts(r, qc.data);
  const detail = [
    v.stopped > 0 ? t("verdictWhere", { gateway: v.byHop.gateway, ingest: v.byHop.ingest, archive: v.byHop.archive }) : null,
    v.lowest ? t("verdictLayer", { layer: layerName(v.lowest) }) : t("verdictFresh", { time: shortDuration(ageSeconds(r.at, now) ?? 0) }),
    c.fault + c.warning > 0 ? t("verdictQc", { fault: c.fault, warning: c.warning }) : null,
  ]
    .filter(Boolean)
    .join(" ");
  const selected = linkedSid(r.streams.map((s) => s.sid), params.get("sid"));
  const stream = r.streams.find((s) => s.sid === selected);
  // A layer whose incidents have all closed is no filter any more.
  const activeLayer = layer && r.open.some((i) => i.root.layer === layer) ? layer : null;

  return (
    <>
      <PageHeader title={t("title")} description={t("description")} />
      <Verdict status={v.status} detail={detail}>
        {headline}
      </Verdict>
      <div className="grid items-start gap-[var(--d-gap-l)] xl:grid-cols-[2fr_3fr]">
        <FaultLadder report={r} layer={activeLayer} onLayer={setLayer} />
        <Container title={t("matrix")} description={t("matrixDescription")}>
          <StreamMatrix report={r} qc={qc.data} at={at} onSelect={select} />
        </Container>
      </div>
      <div className="mt-[var(--d-gap-l)]">
        <OpenIncidents report={r} layer={activeLayer} onLayer={setLayer} now={now} onInspect={select} />
      </div>
      {stream && (
        <div className="mt-[var(--d-gap-l)]">
          <StreamDetail stream={stream} window={linkedWindow(params)} flags={streamFlags(stream, qc.data)} at={at} now={now} onClose={() => select(null)} />
        </div>
      )}
      <div className="mt-[var(--d-gap-l)]">
        <StreamList report={r} qc={qc.data} at={at} now={now} onSelect={select} />
      </div>
      <div className="mt-[var(--d-gap-l)]">
        <History now={now} />
      </div>
    </>
  );
}
