import type { Phase, PhasePick, SeismoTrack, WaveClient } from "@openkaldera/wavecharts";
import type { CatalogEvent, EventType, Volcano } from "../../api";
import type { PickerSettings } from "../../shared/util";
import type { PickerFocus } from "./state";

/** What a panel knows of the picker, and how it can move it. */
export type DockContext = {
  volcano: Volcano | null;
  catalogue: string;
  timeZone: string;
  types: EventType[];
  focus: PickerFocus | null;
  follow: boolean;
  /** The event open in the form. */
  openEventId: string | null;
  /** The seismogram's stations, in track order. */
  stations: string[];
  /** The seismogram's tracks and the chart data worker, for the workbench. */
  tracks: SeismoTrack[];
  client: WaveClient;
  /** Shown and the tab is in front: live video plays only then. */
  active: boolean;
  jumpTo: (t: number) => void;
  openEvent: (e: CatalogEvent) => void;
  settings: PickerSettings;
  setSettings: (p: Partial<PickerSettings>) => void;
  /** The event being picked: its window, picks and saved copy (null until saved). */
  window: { start: number; end: number } | null;
  picks: PhasePick[];
  event: CatalogEvent | null;
  /** The form is read-only (no right to change the event). */
  readOnly: boolean;
  /** Changes the picks on the seismogram and in the form. */
  editPicks: (f: (p: PhasePick[]) => PhasePick[]) => void;
  /** Places (or moves) a phase pick on a stream at a time. */
  placePick: (sid: string, phase: Phase, time: number) => void;
  /** A change the catalogue made to the open event. */
  onEventChanged: (e: CatalogEvent) => void;
  openEventById: (id: string) => void;
  /** Every seismic channel's id. */
  available: string[];
};

/** What the page hands the dock: anything left out takes the empty state (no event, no picks, no tracks). */
export type DockInput = Partial<Omit<DockContext, "active" | "client" | "settings">> & Pick<DockContext, "client" | "settings">;

const noop = () => {};

export function dockContext(input: DockInput, active: boolean): DockContext {
  return {
    volcano: null,
    catalogue: "",
    timeZone: "UTC",
    focus: null,
    follow: false,
    openEventId: null,
    jumpTo: noop,
    openEvent: noop,
    setSettings: noop,
    window: null,
    event: null,
    readOnly: true,
    editPicks: noop,
    placePick: noop,
    onEventChanged: noop,
    openEventById: noop,
    ...input,
    types: input.types ?? [],
    stations: input.stations ?? [],
    tracks: input.tracks ?? [],
    picks: input.picks ?? [],
    available: input.available ?? [],
    active,
  };
}
