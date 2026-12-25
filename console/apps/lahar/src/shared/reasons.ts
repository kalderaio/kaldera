import { formatNumber } from "@openkaldera/app-sdk";
import type { Detector, Reason } from "../api/schemas";
import type { LT } from "./frame";

const n = (v: number) => formatNumber(v, { maximumFractionDigits: 1 });

/** One line per reason: what crossed which threshold. */
export function reasonText(t: LT, r: Reason, detectors: Pick<Detector, "id" | "display_name">[]): string {
  if (r.kind === "flow") return t("reasonFlow", { detector: detectors.find((d) => d.id === r.detector_id)?.display_name ?? r.detector_id ?? "" });
  if (r.kind === "id_curve") return t("reasonId", { value: n(r.value), threshold: n(r.threshold) });
  return t(`reason_${r.kind}`, { value: n(r.value), threshold: n(r.threshold) });
}
