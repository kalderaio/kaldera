import { format } from "@openkaldera/app-sdk";
import { dependents, KIND_LABEL, ROLE_LABEL, routeOf, siteLabel, type NetworkDocument } from "@openkaldera/registry";
import { networkMessages } from "../messages";
import { probeText } from "../probeText";
import { placeStatus, positionText, type ProbeMap, type StatusMap } from "../shared/model";

export type Selection = { kind: "site" | "volcano"; id: string } | null;

export function selectionFor(doc: NetworkDocument, id: string): Selection {
  if (doc.sites.some((s) => s.id === id)) return { kind: "site", id };
  if (doc.volcanoes.some((v) => v.id === id)) return { kind: "volcano", id };
  return null;
}

export function describe(
  doc: NetworkDocument,
  sel: NonNullable<Selection>,
  stationStatus: StatusMap,
  probes: ProbeMap,
  now: number,
): { kind: string; rows: [string, string][] } | null {
  const m = networkMessages;
  if (sel.kind === "site") {
    const s = doc.sites.find((x) => x.id === sel.id);
    if (!s) return null;
    const instruments = doc.instruments.filter((i) => i.site_id === s.id);
    const channels = doc.sensor_channels.filter((c) => instruments.some((i) => i.id === c.instrument_id));
    const route = routeOf(doc, s.id).slice(1).map(siteLabel).join(" → ");
    const relays = dependents(doc, s.id).map(siteLabel).join(", ");
    const st = placeStatus(s, stationStatus);
    const rows: [string, string][] = [
      [format(m, "name"), s.display_name],
      [format(m, "kind"), KIND_LABEL[s.kind]],
      [format(m, "roles"), s.roles.map((r) => ROLE_LABEL[r]).join(", ") || format(m, "none")],
    ];
    if (s.kind === "station") {
      const key = { online: "online", offline: "offline", never_seen: "neverConnected", planned: "planned", facility: "none" } as const;
      rows.push([format(m, "status"), st === "facility" ? "—" : format(m, key[st])]);
      rows.push([format(m, "instruments"), String(instruments.length)]);
      rows.push([format(m, "channels"), channels.map((c) => `${c.code} (${c.unit})`).join(", ") || format(m, "none")]);
    }
    if (route) rows.push([format(m, "route"), route]);
    if (relays) rows.push([format(m, "relays"), relays]);
    for (const l of doc.links.filter((x) => x.from_site_id === s.id || x.to_site_id === s.id)) {
      const out = l.from_site_id === s.id;
      const other = doc.sites.find((x) => x.id === (out ? l.to_site_id : l.from_site_id));
      const name = other ? siteLabel(other) : l.id;
      rows.push([format(m, out ? "linkTo" : "linkFrom", { name }), probeText(probes.get(l.id), now) ?? format(m, "linkNotProbed")]);
    }
    rows.push([format(m, "position"), positionText(s.placement, format(m, "restricted"))]);
    rows.push([format(m, "classification"), s.classification]);
    return { kind: s.kind === "station" ? format(m, "stationKind", { code: s.code }) : KIND_LABEL[s.kind], rows };
  }
  const v = doc.volcanoes.find((x) => x.id === sel.id);
  if (!v) return null;
  return {
    kind: format(m, "legendVolcano"),
    rows: [
      [format(m, "name"), v.display_name],
      [format(m, "gvpNumber"), v.gvp_number],
      [format(m, "type"), v.type],
      [format(m, "position"), positionText(v.placement, format(m, "restricted"))],
    ],
  };
}
