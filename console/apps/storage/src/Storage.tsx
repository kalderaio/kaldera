import { useQueryClient } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router";
import { RefreshCw } from "lucide-react";
import { useEventStreams, useStorage, type Storage as View } from "@openkaldera/sdk";
import { Button, ErrorState, Loading, PageHeader, Verdict, type Freshness } from "@openkaldera/ui";
import { verdict } from "./model";
import { StoreDetail } from "./StoreDetail";
import { StoreTile, TileFrame } from "./StoreTile";
import { useStorageText } from "./text";

/** Storage: verdict → a tile per store → the selected store's days and parts. */
export function Storage() {
  const x = useStorageText();
  const { t } = x;
  const q = useStorage();
  const qc = useQueryClient();
  const v = q.data;
  return (
    <>
      <PageHeader
        title={t("title")}
        description={v?.at ? t("description", { minutes: Math.round((v.interval_seconds || 300) / 60), at: x.time(v.at) }) : undefined}
        actions={
          <Button onClick={() => qc.invalidateQueries({ queryKey: ["storage"] })}>
            <RefreshCw aria-hidden className="size-4" />
            {t("refresh")}
          </Button>
        }
      />
      {q.isPending ? <Loading /> : q.isError || !v ? <ErrorState error={q.error} /> : <Body v={v} />}
    </>
  );
}

function Body({ v }: { v: View }) {
  const x = useStorageText();
  const { t } = x;
  const [params, setParams] = useSearchParams();
  const selected = params.get("store");
  const select = (id: string | null) => setParams(id ? { store: id } : {}, { replace: true });
  const r = verdict(v);

  let status: Freshness = "unknown";
  let headline = t("verdictMeasuring");
  let detail = "";
  if (r.kind === "ok") {
    status = "ok";
    headline = r.growth !== null ? t("verdictOk", { bytes: x.bytes(r.bytes), stores: r.stores, growth: x.bytes(r.growth) }) : t("verdictOkNoGrowth", { bytes: x.bytes(r.bytes), stores: r.stores });
    detail = r.tightest ? t("verdictTightest", { store: x.name(r.tightest.store.id), days: x.days(r.tightest.days) }) : t("verdictNoDisk");
  } else if (r.kind === "problems") {
    status = r.status;
    headline = t("verdictProblems", { count: r.problems.length, first: x.issue(r.problems[0]!.store, r.problems[0]!.issue) });
    detail = r.problems.slice(1).map((p) => x.issue(p.store, p.issue)).join(" · ");
  }
  const open = v.stores.find((s) => s.id === selected && s.configured && !s.error);

  return (
    <>
      <Verdict status={status} detail={detail || undefined}>
        {headline}
      </Verdict>
      {v.at && (
        <>
          <ul className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {v.stores.map((s) => (
              <li key={s.id}>
                <StoreTile s={s} active={open?.id === s.id} onOpen={() => select(open?.id === s.id ? null : s.id)} />
              </li>
            ))}
            <li>
              <KafkaTile />
            </li>
          </ul>
          {open && (
            <div className="mt-6">
              <StoreDetail s={open} onClose={() => select(null)} />
            </div>
          )}
        </>
      )}
    </>
  );
}

/** Kafka keeps messages for replay; its sizes are in messages (Event streams has the details). */
function KafkaTile() {
  const x = useStorageText();
  const { t } = x;
  const q = useEventStreams();
  const v = q.data;
  const configured = !!v?.configured && !!v.at;
  const retained = v?.topics.reduce((s, tp) => s + tp.retained, 0) ?? 0;
  return (
    <TileFrame status={configured ? "ok" : "unknown"} title={t("store_kafka")} subtitle={t("holds_kafka")}>
      {configured ? (
        <>
          <span className="type-figure text-2xl text-fg">{t("kafkaRetained", { count: retained })}</span>
          <p className="text-xs text-fg-muted">{t("kafkaTopics", { count: v!.topics.length })}</p>
        </>
      ) : (
        <p className="text-sm text-fg-muted">{t("notMeasured")}</p>
      )}
      <Link to="/event-streams" className="mt-auto pt-2 text-sm text-link hover:underline">
        {t("openEventStreams")} →
      </Link>
    </TileFrame>
  );
}
