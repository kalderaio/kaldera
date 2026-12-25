/** Formatting and settings shared by the picker's pages. */
import { formatNumber } from "@openkaldera/app-sdk";
import { toChannel, type Channel, type StreamInfo } from "@openkaldera/sdk";
import { formatInstant } from "@openkaldera/wavecharts";

/** Energy in joules with an SI prefix: "3.2 MJ". Observatories report MJ; 10¹² erg = 0.1 MJ. */
export function formatEnergy(j: number | null | undefined): string {
  if (j === null || j === undefined || !Number.isFinite(j)) return "–";
  const a = Math.abs(j);
  const [div, unit] = a >= 1e12 ? [1e12, "TJ"] : a >= 1e9 ? [1e9, "GJ"] : a >= 1e6 ? [1e6, "MJ"] : a >= 1e3 ? [1e3, "kJ"] : [1, "J"];
  return `${formatNumber(j / div, { maximumFractionDigits: j / div >= 100 ? 0 : 2 })} ${unit}`;
}

export function formatMagnitude(m: number | null | undefined): string {
  return m === null || m === undefined ? "–" : formatNumber(m, { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}

export function formatDuration(s: number): string {
  if (s < 60) return `${formatNumber(s, { maximumFractionDigits: 1 })} s`;
  const m = Math.floor(s / 60);
  const r = Math.round(s - m * 60);
  return `${m} min ${r} s`;
}

/** "2026-11-28 14:05:30" in the volcano's zone (no milliseconds: catalogue precision is shown in the picker). */
export function localTime(iso: string | number, timeZone: string, ms = false): string {
  const t = typeof iso === "number" ? iso : Date.parse(iso);
  return formatInstant(t, timeZone, ms);
}

/** Seismic waveform channels (seismometers and accelerometers), the picker's candidates. */
export function seismicChannels(streams: StreamInfo[]): Channel[] {
  return streams
    .filter((s) => s.kind === "waveform" && s.sample_rate >= 10)
    .map(toChannel)
    .filter((c) => c.group === "seismic")
    .sort((a, b) => a.station.localeCompare(b.station) || a.location.localeCompare(b.location) || compareComponent(a.channel, b.channel));
}

function compareComponent(a: string, b: string): number {
  const order = (c: string) => ("ZNE".indexOf(c[2] ?? "") + 4) % 4;
  return a.slice(0, 2).localeCompare(b.slice(0, 2)) || order(a) - order(b);
}

/** Default seismogram channels: the vertical of each station (at most 8), else the first channels. */
export function defaultTracks(channels: Channel[], max = 8): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const c of channels) {
    if (c.component !== "Z" || seen.has(c.stationKey)) continue;
    seen.add(c.stationKey);
    out.push(c.sid);
    if (out.length >= max) break;
  }
  return out.length ? out : channels.slice(0, max).map((c) => c.sid);
}

export const MAX_TRACKS = 16;

export type PickerSettings = {
  /** The volcano the channels were chosen on; on another one its own stations show first. */
  volcano: string | null;
  heliSid: string | null;
  durationH: number;
  intervalMin: number;
  heliFilter: string | null;
  seisSids: string[] | null;
  seisFilter: string | null;
  scaling: "shared" | "track";
  selectionMin: number;
  lastType: string | null;
  /** The helicorder's share of the chart area's width, in percent (the splitter between the two charts). */
  splitPct: number;
  /** Which clock times are shown in: the volcano's zone, UTC, or the browser's own zone. */
  zone: ZoneChoice;
  /** The side panel's width in pixels, whether it follows the picker's time, and what it last showed. */
  dockWidth: number;
  dockFollow: boolean;
  dockLast: string | null;
  dockCamera: string | null;
  dockStream: string | null;
  /** The channel the workbench panel analyses. */
  dockWorkbenchSid: string | null;
  /** The filter bank's channel and bands ("1-2, 2-4"); null for the defaults. */
  dockBankSid: string | null;
  dockBankBands: string | null;
  /** The seismogram shows Z, R, T instead of Z, N, E. */
  rotateZrt: boolean;
};

export type ZoneChoice = "volcano" | "utc" | "local";

export const DEFAULT_SETTINGS: PickerSettings = {
  volcano: null,
  heliSid: null,
  durationH: 12,
  intervalMin: 30,
  heliFilter: "bp:0.5:15",
  seisSids: null,
  seisFilter: "bp:1:15",
  scaling: "shared",
  selectionMin: 5,
  lastType: null,
  splitPct: 36,
  zone: "volcano",
  dockWidth: 360,
  dockFollow: true,
  dockLast: null,
  dockCamera: null,
  dockStream: null,
  dockWorkbenchSid: null,
  dockBankSid: null,
  dockBankBands: null,
  rotateZrt: false,
};

export const SPLIT_MIN = 20;
export const SPLIT_MAX = 70;

/** A splitter position kept within bounds, so neither chart can be squeezed away. */
export function clampSplit(pct: number): number {
  return Math.round(Math.min(SPLIT_MAX, Math.max(SPLIT_MIN, pct)) * 10) / 10;
}

const KEY = "kal.picker.settings.v1";

export function loadSettings(): PickerSettings {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return DEFAULT_SETTINGS;
    const v = JSON.parse(raw) as Partial<PickerSettings>;
    return { ...DEFAULT_SETTINGS, ...v };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function saveSettings(s: PickerSettings): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    // private mode: settings last for the session only
  }
}

export const FILTERS: { value: string; label: string }[] = [
  { value: "", label: "filterNone" },
  { value: "bp:0.5:15", label: "0.5–15 Hz" },
  { value: "bp:1:15", label: "1–15 Hz" },
  { value: "bp:1:5", label: "1–5 Hz" },
  { value: "bp:2:8", label: "2–8 Hz" },
  { value: "bp:5:20", label: "5–20 Hz" },
  { value: "hp:1", label: "> 1 Hz" },
  { value: "lp:1", label: "< 1 Hz" },
];

/**
 * Pick probabilities a machine-learning picker wrote into the event's note, e.g.
 * "PhaseNet (instance): ST01 P 0.97, ST01 S 0.71", by "<station>|<phase>". Used when a pick has no probability field.
 */
export function noteProbabilities(note: string): Map<string, number> {
  const out = new Map<string, number>();
  for (const m of note.matchAll(/\b([A-Z0-9]{2,6}) (P|S) (0(?:\.\d+)?|1(?:\.0+)?)\b/g)) out.set(`${m[1]}|${m[2]}`, Number(m[3]));
  return out;
}
