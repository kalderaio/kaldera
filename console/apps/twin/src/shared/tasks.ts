import type { Prediction } from "../api/schemas";
import type { TT } from "./condition";

const TITLE = { replace_battery: "actReplaceBattery", recentre_mass: "actRecentreMass", free_storage: "actFreeStorage", inspect_link: "actInspectLink" } as const;
const CHECKLIST = { replace_battery: "actReplaceBatteryChecklist", recentre_mass: "actRecentreMassChecklist", free_storage: "actFreeStorageChecklist", inspect_link: "actInspectLinkChecklist" } as const;

/** The suggested work in the reader's language: a title and checklist items (one catalog entry, items split on "|"). */
export const suggestedTitle = (t: TT, p: Prediction, where: string) => t(TITLE[p.suggested.action], { where });
export const suggestedChecklist = (t: TT, p: Prediction) => t(CHECKLIST[p.suggested.action]).split("|").map((s) => s.trim()).filter(Boolean);
