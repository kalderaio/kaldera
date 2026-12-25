import { format } from "@openkaldera/i18n";
import type { AcquisitionInput } from "./api";
import { registryMessages } from "./messages";
import type { Acquisition, NetworkDocument } from "./schema";

export type AcquisitionProblem =
  | "acqNameRequired"
  | "acqInstrumentRequired"
  | "acqHostRequired"
  | "acqPlatformOutput"
  | "acqManagedLegacy"
  | "acqStationRequired"
  | "acqEndpointCredentials"
  | "acqEndpointFormat";

/** Methods the platform runs: their data goes to the platform. */
export const isPlatformMethod = (method: string) => method === "agent-driver" || method === "agent-program" || method === "gateway";
export const isLegacyMethod = (method: string) => method === "legacy-script";

const HOST_PORT = /^[^\s:/@]+:(\d{1,5})$/;
const SERIAL = /^serial:(\/dev\/\S+|COM\d+)$/i;

/** host:port, serial:/dev/… or serial:COMn; credentials (user:pass@host, a URL with a user) are refused before anything else. */
export function endpointProblem(endpoint: string): AcquisitionProblem | null {
  const e = endpoint.trim();
  if (!e) return null;
  if (e.includes("@") || /:\/\/[^/]*:[^/]*@/.test(e) || /(password|passwd|pwd|token)=/i.test(e)) return "acqEndpointCredentials";
  if (SERIAL.test(e)) return null;
  const m = HOST_PORT.exec(e);
  if (!m || Number(m[1]) < 1 || Number(m[1]) > 65535) return "acqEndpointFormat";
  return null;
}

/** The registry's rules, checked before sending so the form can say what is wrong. */
export function acquisitionProblems(a: AcquisitionInput): AcquisitionProblem[] {
  const out: AcquisitionProblem[] = [];
  if (!a.display_name.trim()) out.push("acqNameRequired");
  if (a.instrument_ids.length === 0) out.push("acqInstrumentRequired");
  if (!a.host_asset_id) out.push("acqHostRequired");
  if (isPlatformMethod(a.method) && a.output !== "platform") out.push("acqPlatformOutput");
  if (a.state === "managed" && isLegacyMethod(a.method)) out.push("acqManagedLegacy");
  if (!isLegacyMethod(a.method) && !(a.station_code ?? "").trim()) out.push("acqStationRequired");
  const ep = endpointProblem(a.endpoint ?? "");
  if (ep) out.push(ep);
  return out;
}

/** The fields that differ from the stored acquisition, so an edit leaves the rest (a hidden endpoint) alone. */
export function acquisitionPatch(before: Acquisition, after: AcquisitionInput): Partial<AcquisitionInput> {
  const patch: Record<string, unknown> = {};
  const same = (x: unknown, y: unknown) => JSON.stringify(x) === JSON.stringify(y);
  const was: Record<string, unknown> = { ...before };
  for (const [k, v] of Object.entries(after)) {
    const old = was[k] ?? (Array.isArray(v) ? [] : "");
    if (!same(old, v ?? (Array.isArray(old) ? [] : ""))) patch[k] = v ?? "";
  }
  return patch as Partial<AcquisitionInput>;
}

/** Links that touch the place of an instrument or of the computer, the likely path of the data. */
export function suggestedLinks(doc: NetworkDocument, instrumentIds: string[], hostAssetId: string): string[] {
  const sites = new Set<string>();
  for (const id of instrumentIds) {
    const i = doc.instruments.find((x) => x.id === id);
    if (i) sites.add(i.site_id);
  }
  const host = doc.assets.find((a) => a.id === hostAssetId);
  if (host?.site_id) {
    sites.add(host.site_id);
    // A computer in a room runs at that room's building.
    const room = doc.sites.find((s) => s.id === host.site_id);
    if (room?.kind === "room" && room.parent_id) sites.add(room.parent_id);
  }
  return doc.links.filter((l) => sites.has(l.from_site_id) || sites.has(l.to_site_id)).map((l) => l.id);
}

/** Computers an acquisition can run on: edge-computer assets not decommissioned. */
export function edgeComputers(doc: NetworkDocument) {
  return doc.assets.filter((a) => a.kind === "edge-computer" && a.lifecycle !== "decommissioned").sort((a, b) => a.asset_tag.localeCompare(b.asset_tag));
}

const label = (prefix: string, v: string) => (`${prefix}.${v}` in registryMessages.en ? format(registryMessages, `${prefix}.${v}` as never) : v);
export const methodLabel = (v: string) => label("acqMethod", v);
export const protocolLabel = (v: string) => label("acqProtocol", v);
export const outputLabel = (v: string) => label("acqOutput", v);
export const acquisitionStateLabel = (v: string) => label("acqState", v);
export const osLabel = (v: string) => label("os", v);
