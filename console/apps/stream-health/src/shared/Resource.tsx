import { useT } from "@openkaldera/app-sdk";
import type { HealthResource } from "@openkaldera/sdk";
import { streamHealthMessages } from "../messages";
import { KIND_KEY } from "./labels";

/** A resource in words: "Station XX.ST01", "Channel FDSN:XX_ST01_00_H_H_Z". */
export function Resource({ r }: { r: HealthResource }) {
  const t = useT(streamHealthMessages);
  return <>{t("resource", { kind: KIND_KEY[r.kind] ? t(KIND_KEY[r.kind]!) : r.kind, id: r.id })}</>;
}
