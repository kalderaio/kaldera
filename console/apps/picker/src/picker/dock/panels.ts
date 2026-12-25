/** The side panels, in rail order. A new panel is one entry here, a component and its messages. */
import type { ComponentType } from "react";
import { Activity, Aperture, AudioWaveform, Bell, Cctv, CircleDot, Crosshair, GitCompareArrows, Images, ListOrdered, LocateFixed, Rows4, Ruler, type LucideIcon } from "lucide-react";
import type { DockContext } from "./context";
import type { DockPanelId } from "./state";
import { AlertsPanel } from "./panels/AlertsPanel";
import { FilterBankPanel } from "./panels/FilterBankPanel";
import { LocatePanel } from "./panels/LocatePanel";
import { MagnitudePanel } from "./panels/MagnitudePanel";
import { MechanismPanel } from "./panels/MechanismPanel";
import { MomentTensorPanel } from "./panels/MomentTensorPanel";
import { RefinePanel } from "./panels/RefinePanel";
import { SimilarPanel } from "./panels/SimilarPanel";
import { CamerasPanel } from "./panels/CamerasPanel";
import { EventsPanel } from "./panels/EventsPanel";
import { GalleryPanel } from "./panels/GalleryPanel";
import { TrendPanel } from "./panels/TrendPanel";
import { WorkbenchPanel } from "./panels/WorkbenchPanel";

export type DockPanelDef = {
  id: DockPanelId;
  icon: LucideIcon;
  title: "dockWorkbench" | "dockLocate" | "dockMagnitude" | "dockRefine" | "dockMechanism" | "dockMomentTensor" | "dockSimilar" | "dockBank" | "dockCameras" | "dockGallery" | "dockEvents" | "dockAlerts" | "dockTrend";
  /** Follows the picker's time (shows the follow switch). */
  timed: boolean;
  Body: ComponentType<{ ctx: DockContext }>;
};

export const PANELS: DockPanelDef[] = [
  { id: "workbench", icon: AudioWaveform, title: "dockWorkbench", timed: true, Body: WorkbenchPanel },
  { id: "locate", icon: LocateFixed, title: "dockLocate", timed: false, Body: LocatePanel },
  { id: "magnitude", icon: Ruler, title: "dockMagnitude", timed: false, Body: MagnitudePanel },
  { id: "refine", icon: Crosshair, title: "dockRefine", timed: false, Body: RefinePanel },
  { id: "mechanism", icon: CircleDot, title: "dockMechanism", timed: false, Body: MechanismPanel },
  { id: "momenttensor", icon: Aperture, title: "dockMomentTensor", timed: false, Body: MomentTensorPanel },
  { id: "similar", icon: GitCompareArrows, title: "dockSimilar", timed: false, Body: SimilarPanel },
  { id: "bank", icon: Rows4, title: "dockBank", timed: true, Body: FilterBankPanel },
  { id: "cameras", icon: Cctv, title: "dockCameras", timed: false, Body: CamerasPanel },
  { id: "gallery", icon: Images, title: "dockGallery", timed: true, Body: GalleryPanel },
  { id: "events", icon: ListOrdered, title: "dockEvents", timed: true, Body: EventsPanel },
  { id: "alerts", icon: Bell, title: "dockAlerts", timed: false, Body: AlertsPanel },
  { id: "trend", icon: Activity, title: "dockTrend", timed: true, Body: TrendPanel },
];
