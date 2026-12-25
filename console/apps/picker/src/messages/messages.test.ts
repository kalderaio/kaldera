import { describe, expect, it } from "vitest";
import { alertsMessages } from "./alerts";
import { cataloguesMessages } from "./catalogues";
import { classificationMessages } from "./classification";
import { commonMessages } from "./common";
import { dockMessages } from "./dock";
import { eventModelMessages } from "./eventModel";
import { eventsMessages } from "./events";
import { hypocentresMessages } from "./hypocentres";
import { hypocentres3dMessages } from "./hypocentres3d";
import { locationMessages } from "./location";
import { pickerAreaMessages } from "./picker";
import { rangeMessages } from "./range";
import { seismicityMessages } from "./seismicity";
import { toolsMessages } from "./tools";
import { workspaceMessages } from "./workspace";

const AREAS = { commonMessages, pickerAreaMessages, eventsMessages, seismicityMessages, alertsMessages, hypocentresMessages, hypocentres3dMessages, workspaceMessages, rangeMessages, classificationMessages, locationMessages, cataloguesMessages, dockMessages, toolsMessages, eventModelMessages };

describe("picker messages", () => {
  it("no key is defined by two areas (the merge would silently keep only the last)", () => {
    const seen = new Map<string, string>();
    const clashes: string[] = [];
    for (const [area, m] of Object.entries(AREAS)) {
      for (const k of Object.keys(m.en)) {
        if (seen.has(k)) clashes.push(`${k}: ${seen.get(k)} and ${area}`);
        else seen.set(k, area);
      }
    }
    expect(clashes).toEqual([]);
  });

  it("every area has the same keys in English and Indonesian", () => {
    for (const m of Object.values(AREAS)) expect(Object.keys(m.id).sort()).toEqual(Object.keys(m.en).sort());
  });
});
