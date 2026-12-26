import { defineMessages } from "@openkaldera/app-sdk";
import { alertsMessages } from "./alerts";
import { cataloguesMessages } from "./catalogues";
import { classificationMessages } from "./classification";
import { commonMessages } from "./common";
import { dockMessages } from "./dock";
import { eventModelMessages } from "./eventModel";
import { eventsMessages } from "./events";
import { filesMessages } from "./files";
import { hypocentresMessages } from "./hypocentres";
import { hypocentres3dMessages } from "./hypocentres3d";
import { locateMessages } from "./locate";
import { locationMessages } from "./location";
import { pickerAreaMessages } from "./picker";
import { rangeMessages } from "./range";
import { seismicityMessages } from "./seismicity";
import { toolsMessages } from "./tools";
import { workspaceMessages } from "./workspace";

/** The picker app's messages, kept per area and merged under one namespace. */
export const pickerMessages = defineMessages("app.picker", {
  en: { ...commonMessages.en, ...pickerAreaMessages.en, ...eventsMessages.en, ...seismicityMessages.en, ...alertsMessages.en, ...hypocentresMessages.en, ...hypocentres3dMessages.en, ...workspaceMessages.en, ...rangeMessages.en, ...classificationMessages.en, ...locationMessages.en, ...cataloguesMessages.en, ...dockMessages.en, ...toolsMessages.en, ...locateMessages.en, ...eventModelMessages.en, ...filesMessages.en },
  id: { ...commonMessages.id, ...pickerAreaMessages.id, ...eventsMessages.id, ...seismicityMessages.id, ...alertsMessages.id, ...hypocentresMessages.id, ...hypocentres3dMessages.id, ...workspaceMessages.id, ...rangeMessages.id, ...classificationMessages.id, ...locationMessages.id, ...cataloguesMessages.id, ...dockMessages.id, ...toolsMessages.id, ...locateMessages.id, ...eventModelMessages.id, ...filesMessages.id },
});
