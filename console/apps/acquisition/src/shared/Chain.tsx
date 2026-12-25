import { Fragment, type ReactNode } from "react";
import { ChevronRight, Cpu, Database, FileText, Gauge, Radio, Server } from "lucide-react";
import { clsx } from "clsx";
import { format } from "@openkaldera/app-sdk";
import { osLabel, outputLabel, registryMessages, siteLocation, type Acquisition, type NetworkDocument } from "@openkaldera/registry";
import { FRESHNESS_COLOR, StatusGlyph, type Freshness } from "@openkaldera/ui";
import { chainOf, type Live } from "../model";
import { useAcquisitionT } from "../text";

type HopProps = { icon: typeof Cpu; title: string; sub?: string; status: Freshness; large?: boolean };

function Hop({ icon: Icon, title, sub, status, large }: HopProps) {
  const t = useAcquisitionT();
  return (
    <span
      className={clsx("flex min-w-0 items-center gap-2 rounded-lg border-2 bg-surface", large ? "px-3 py-2" : "px-2 py-1")}
      style={{ borderColor: FRESHNESS_COLOR[status] }}
    >
      <Icon aria-hidden className={clsx("shrink-0 text-fg-muted", large ? "size-5" : "size-4")} />
      <span className="min-w-0">
        <span className={clsx("block truncate font-medium text-fg", large ? "text-sm" : "text-xs")}>{title}</span>
        {sub && <span className="block truncate text-xs text-fg-muted">{sub}</span>}
      </span>
      <StatusGlyph status={status} size={large ? 14 : 10} />
      <span className="sr-only">{t(`hop_${status}`)}</span>
    </span>
  );
}

const Arrow = () => <ChevronRight aria-hidden className="size-4 shrink-0 text-fg-subtle" />;

/** The acquisition as its path: instruments → links → computer → destination, each hop coloured by its state. */
export function Chain({ doc, acquisition: a, live, large = false }: { doc: NetworkDocument; acquisition: Acquisition; live: Live; large?: boolean }) {
  const t = useAcquisitionT();
  const c = chainOf(doc, a, live);
  const host = doc.assets.find((x) => x.id === a.host_asset_id);
  const hops: ReactNode[] = [];
  hops.push(
    ...c.instruments.map((i) => (
      <Hop key={`i-${i.id}`} icon={Gauge} title={i.model ? t("instrumentHop", { kind: i.kind, model: i.model }) : i.kind} sub={i.siteId ? siteLocation(doc, i.siteId) : undefined} status={c.instrumentStatus} large={large} />
    )),
  );
  if (c.instruments.length === 0) hops.push(<Hop key="i-none" icon={Gauge} title={t("noInstrument")} status="unknown" large={large} />);
  for (const l of c.links) {
    hops.push(
      <Hop
        key={`l-${l.id}`}
        icon={Radio}
        title={l.kind ? format(registryMessages, `linkKind.${l.kind}` as never) : l.id}
        sub={!l.probed ? t("linkNotProbed") : l.status === "ok" ? t("linkUp") : l.status === "stopped" ? t("linkDown") : t("linkUnknown")}
        status={l.status}
        large={large}
      />,
    );
  }
  hops.push(
    <Hop
      key="host"
      icon={Cpu}
      title={host?.asset_tag || t("unknownComputer")}
      sub={host ? [host.os ? osLabel(host.os) : "", host.site_id ? siteLocation(doc, host.site_id) : ""].filter(Boolean).join(" · ") || undefined : undefined}
      status={c.computerStatus}
      large={large}
    />,
  );
  const d = c.destination;
  hops.push(
    <Hop
      key="dest"
      icon={d.output === "platform" ? Server : d.output === "file" ? FileText : Database}
      title={outputLabel(d.output)}
      sub={d.output === "platform" ? a.station_code || undefined : d.detail || t("notMonitored")}
      status={d.status}
      large={large}
    />,
  );
  return (
    <span className={clsx("flex flex-wrap items-center", large ? "gap-2" : "gap-1.5")}>
      {hops.map((h, i) => (
        <Fragment key={i}>
          {i > 0 && <Arrow />}
          {h}
        </Fragment>
      ))}
    </span>
  );
}
