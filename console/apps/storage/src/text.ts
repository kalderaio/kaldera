/** The page's wording for stores, sizes and durations, in the current locale. */
import { formatBytes, formatDateTime, formatNumber, intlTag } from "@openkaldera/i18n";
import { useT } from "@openkaldera/app-sdk";
import type { Store } from "@openkaldera/sdk";
import type { Freshness } from "@openkaldera/ui";
import { storageMessages } from "./messages";
import { freeFraction, type StoreIssue } from "./model";

type Key = keyof (typeof storageMessages)["en"];
export const STORE_IDS = ["archive", "clickhouse", "segments", "registry", "postgres"] as const;
type StoreId = (typeof STORE_IDS)[number];
const isKnown = (id: string): id is StoreId => (STORE_IDS as readonly string[]).includes(id);

/** Keys must match storagestats.SegmentGroup. */
const PART_KEYS: Record<string, Key> = { "camera-stills": "part_cameraStills", "camera-clips": "part_cameraClips", gnss: "part_gnss" };

export function useStorageText() {
  const t = useT(storageMessages);
  const bytes = (n: number) => formatBytes(n);
  const name = (id: string) => (isKnown(id) || id === "kafka" ? t(`store_${id}` as Key) : id);
  const holds = (id: string) => (isKnown(id) || id === "kafka" ? t(`holds_${id}` as Key) : "");
  const items = (s: Store) => (isKnown(s.id) ? t(`items_${s.id}` as Key, { count: s.items }) : formatNumber(s.items));
  const days = (d: number) => {
    const n = Math.max(0, d);
    // Whole units: "about 3 years", "about 5 months", "about 12 days".
    const unit = n >= 730 ? "year" : n >= 60 ? "month" : "day";
    const value = unit === "year" ? n / 365 : unit === "month" ? n / 30.4 : n;
    return new Intl.NumberFormat(intlTag(), { style: "unit", unit, unitDisplay: "long", maximumFractionDigits: 0 }).format(Math.max(1, Math.round(value)));
  };
  const pct = (f: number) => formatNumber(f, { style: "percent", maximumFractionDigits: 0 });
  const state = (s: Freshness) => t(({ ok: "stateOk", late: "stateLate", stopped: "stateStopped", unknown: "stateUnknown" } as const)[s]);
  const time = (iso: string) => formatDateTime(iso, { timeStyle: "short" });
  const issue = (s: Store, i: Exclude<StoreIssue, null>) => {
    const free = freeFraction(s);
    const left = s.disk && s.growth_per_day ? s.disk.free / s.growth_per_day : 0;
    if (i === "notMeasured") return t("notMeasured");
    return t(`issue_${i}` as Key, { store: name(s.id), free: bytes(s.disk?.free ?? 0), pct: pct(free ?? 0), days: days(left) });
  };
  const part = (name: string) => PART_KEYS[name] ? t(PART_KEYS[name]) : name;
  return { t, bytes, name, holds, items, days, pct, state, time, issue, part };
}
