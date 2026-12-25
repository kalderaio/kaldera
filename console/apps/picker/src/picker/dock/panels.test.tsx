/** Each side panel's data handling against stubbed services, and the panel frame: rail, URL, Esc, resize, keys. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useState, type ReactNode } from "react";
import { MemoryRouter, useLocation } from "react-router";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { setToken } from "@openkaldera/sdk";
import { WaveClient } from "@openkaldera/wavecharts";
import { eventSchema, type CatalogEvent } from "../../api";
import { DEFAULT_SETTINGS, type PickerSettings } from "../../shared/util";
import { useAcceptShortcut } from "../useAcceptShortcut";
import type { DockContext } from "./context";
import { Dock } from "./Dock";
import { AlertsPanel } from "./panels/AlertsPanel";
import { CamerasPanel } from "./panels/CamerasPanel";
import { EventsPanel } from "./panels/EventsPanel";
import { GalleryPanel } from "./panels/GalleryPanel";
import { TrendPanel, rsamStreams } from "./panels/TrendPanel";
import { DOCK_MIN } from "./state";
import { useDock } from "./useDock";

const NOW = Date.parse("2026-12-05T12:00:00Z");
const iso = (t: number) => new Date(t).toISOString();

const ev = (id: string, minsAgo: number, extra: Record<string, unknown> = {}): CatalogEvent =>
  eventSchema.parse({
    id, volcano: "volcano1", time: iso(NOW - minsAgo * 60_000), duration_s: 20, type: "VTA", evaluation_mode: "manual", evaluation_status: "preliminary",
    created_at: iso(NOW), updated_at: iso(NOW), version: 1, magnitude: 1.2, magnitude_type: "ML", ...extra,
  });

const alert = { id: "al-1", volcano: "volcano1", rule_id: "vt", display_name: "VT swarm", severity: "warning", measure: "count", types: ["VTA"], window_s: 3600, threshold: 5, state: "firing", started_at: iso(NOW - 30 * 60_000), updated_at: iso(NOW), value: 7, peak: 7 };
const rule = (id: string, name: string, ratio: number, state = "ok") => ({ id, display_name: name, types: ["VTA"], measure: "count", window_s: 3600, threshold: 10, severity: "warning", value: ratio * 10, ratio, state });
const mediaStream = (sid: string, station: string, kind = "image") => ({ sid, network: "XX", station, kind, format: "jpeg", segment_seconds: 30, sensor: "", restricted: false, files: 1, bytes: 1, files_24h: 1, bytes_24h: 1, latest: { start: iso(NOW - 30_000), sha256: `${sid}-latest`, size: 10 }, first: null });

type Route = (url: URL) => unknown;
let routes: Record<string, Route>;
let calls: URL[];

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  setToken("test-token");
  calls = [];
  routes = {
    "/api/live/v1/feeds": () => ({ relay: "ok", feeds: [{ name: "", id: "st01-crater", site_id: "site-st01", label: "Crater, live", path: "live/st01-crater", state: { ready: true, viewers: 0 } }] }),
    "/api/data/v1/segments/streams": (u) =>
      u.searchParams.get("kind") === "image"
        ? { streams: [mediaStream("FDSN:XX_ST01_CM_Y_I_V", "ST01"), mediaStream("FDSN:XX_ST02_CM_Y_I_V", "ST02")] }
        : { streams: [mediaStream("FDSN:XX_ST01_CM_Y_V_V", "ST01", "video"), mediaStream("FDSN:XX_ST01_CM_Y_I_V", "ST01")] },
    "/api/registry/v1/network": () => null,
    "/api/data/v1/segments": (u) => {
      const to = Date.parse(u.searchParams.get("to")!);
      const from = Date.parse(u.searchParams.get("from")!);
      const out = [];
      for (let t = Math.floor(to / 60_000) * 60_000 - 60_000; t >= from && out.length < 30; t -= 60_000) out.push({ sid: u.searchParams.get("sid"), start: iso(t), end: iso(t + 60_000), format: "jpeg", size: "10", sha256: `f${t}` });
      return { segments: out, more: false };
    },
    "/api/events/v1/events": () => ({ events: [ev("old", 120), ev("new", 5), ev("gone", 50, { deleted_at: iso(NOW) }), ev("mid", 60, { type: "LF", magnitude: null })] }),
    "/api/events/v1/alerts": (u) => ({ alerts: u.searchParams.get("state") === "firing" ? [alert] : [] }),
    "/api/events/v1/alert-rules": () => ({ rules: [rule("a", "Daily energy", 0.2), rule("vt", "VT swarm", 1.4, "firing")] }),
    "/api/fdsnws/v1/streams": () => ({
      streams: ["ST01", "ST02", "ST03"].map((s) => ({ sid: `FDSN:XX_${s}_RS_U_X_Z`, network: "XX", station: s, location: "RS", channel: "UXZ", kind: "scalar", sample_rate: 1 / 60 })),
    }),
    "/api/fdsnws/v1/series": (u) => ({
      sid: u.searchParams.get("sid"), kind: "scalar", sample_rate: 1 / 60, start: u.searchParams.get("start"), end: u.searchParams.get("end"), decimated: false, gaps: [],
      points: [0, 1, 2, 3].map((i) => ({ t: iso(NOW - (4 - i) * 3600_000), min: i === 2 ? 90 : 10, max: i === 2 ? 90 : 10 })),
    }),
    "/api/device/v1/stations/status": () => ({ checked_at: iso(NOW), stations: [{ station_id: "ST01", status: "online", last_seen: iso(NOW), pending_bytes: 0, desired_version: 1, sample_interval_ms: 1000 }, { station_id: "ST02", status: "offline", last_seen: iso(NOW), pending_bytes: 0, desired_version: 1, sample_interval_ms: 1000 }] }),
  };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) => {
      const u = new URL(input, "http://x");
      calls.push(u);
      if (u.pathname === "/api/data/v1/segments/content") return new Response(new Blob(["img"]), { status: 200 });
      const r = routes[u.pathname];
      if (!r) return json({ error: "not found" }, 404);
      const body = r(u);
      return body === null ? json({ error: "forbidden" }, 403) : json(body);
    }),
  );
  URL.createObjectURL = vi.fn(() => "blob:x");
  URL.revokeObjectURL = vi.fn();
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function ctxOf(patch: Partial<DockContext> = {}): DockContext {
  return {
    volcano: { id: "volcano1", display_name: "Volcano 1", timezone: "UTC" } as DockContext["volcano"],
    catalogue: "main",
    timeZone: "UTC",
    types: [{ code: "VTA", name_en: "VT-A", name_id: "VT-A", color: "#d6336c", observation: "", sort: 1, active: true }],
    focus: null,
    follow: true,
    openEventId: null,
    stations: [],
    tracks: [],
    client: new WaveClient({ token: () => null, inline: true }),
    active: false,
    jumpTo: vi.fn(),
    openEvent: vi.fn(),
    settings: DEFAULT_SETTINGS,
    setSettings: vi.fn(),
    window: null,
    picks: [],
    event: null,
    readOnly: false,
    editPicks: vi.fn(),
    placePick: vi.fn(),
    onEventChanged: vi.fn(),
    openEventById: vi.fn(),
    available: [],
    ...patch,
  };
}

function wrap(children: ReactNode, path = "/") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, refetchInterval: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[path]}>{children}</MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("live cameras", () => {
  it("shows the live feed large with its station's still, and the other cameras as tiles", async () => {
    const ctx = ctxOf();
    wrap(<CamerasPanel ctx={ctx} />);
    expect(await screen.findByText("Crater, live")).toBeTruthy();
    // The registry is refused: the feed keeps no station, so both stills are cameras of their own.
    const tiles = await screen.findAllByRole("button", { name: /^Show / });
    expect(tiles).toHaveLength(2);
    fireEvent.click(tiles[0]!);
    expect(ctx.setSettings).toHaveBeenCalledWith({ dockCamera: "FDSN:XX_ST01_CM_Y_I_V" });
  });

  it("shows the chosen still camera's newest picture and offers no play button", async () => {
    wrap(<CamerasPanel ctx={ctxOf({ settings: { ...DEFAULT_SETTINGS, dockCamera: "FDSN:XX_ST02_CM_Y_I_V" } })} />);
    expect(await screen.findByRole("img", { name: /at 2026-12-05 11:59:30/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /live video/ })).toBeNull();
  });
});

describe("camera gallery", () => {
  it("asks for the captures around the picker's time and marks the nearest one, shown large", async () => {
    const at = NOW - 3600_000 + 20_000;
    const ctx = ctxOf({ focus: { start: at, end: at + 60_000, at, event: true } });
    wrap(<GalleryPanel ctx={ctx} />);
    const near = await screen.findByRole("button", { name: "Open the capture of 11:00:00" });
    expect(near.getAttribute("aria-current")).toBe("time");
    const q = calls.find((u) => u.pathname === "/api/data/v1/segments")!;
    expect(q.searchParams.get("sid")).toBe("FDSN:XX_ST01_CM_Y_I_V");
    expect(q.searchParams.get("from")).toBe(iso(at - 10 * 60_000 - 20_000));
    expect(screen.getByText(/Around the event's onset/)).toBeTruthy();
    expect(screen.getByText("−20 s")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show this time in the seismogram" }));
    expect(ctx.jumpTo).toHaveBeenCalledWith(NOW - 3600_000);
  });

  it("not following, shows the last hour, newest first", async () => {
    wrap(<GalleryPanel ctx={ctxOf({ follow: false, focus: { start: 0, end: 1, at: 0, event: false } })} />);
    const frames = await screen.findAllByRole("button", { name: /^Open the capture/ });
    expect(frames[0]!.getAttribute("aria-label")).toBe("Open the capture of 12:00:00");
    expect(screen.getByText(/The last hour/)).toBeTruthy();
  });
});

describe("events", () => {
  it("lists the catalogue's events newest first without deleted ones, and opens one on click", async () => {
    const ctx = ctxOf({ openEventId: "mid" });
    wrap(<EventsPanel ctx={ctx} />);
    const list = await screen.findByRole("list", { name: "Events, newest first" });
    const rows = within(list).getAllByRole("button");
    expect(rows.map((r) => r.textContent?.slice(0, 3))).toEqual(["VTA", "LF1", "VTA"]);
    expect(rows[1]!.getAttribute("aria-current")).toBe("true");
    fireEvent.click(rows[0]!);
    expect((ctx.openEvent as ReturnType<typeof vi.fn>).mock.calls[0]![0].id).toBe("new");
    const q = calls.find((u) => u.pathname === "/api/events/v1/events")!;
    expect(q.searchParams.get("volcano")).toBe("volcano1");
    expect(screen.getByRole("img", { name: /3 events from/ })).toBeTruthy();
  });
});

describe("alerts and activity", () => {
  it("shows the firing alert with a jump to its start, and every rule as a meter, highest first", async () => {
    const ctx = ctxOf();
    wrap(<AlertsPanel ctx={ctx} />);
    expect(await screen.findByRole("list", { name: "Firing now" })).toBeTruthy();
    const meters = await screen.findAllByRole("meter");
    expect(meters.map((m) => m.getAttribute("aria-label"))).toEqual(["VT swarm: 14 of threshold 10 (140%)", "Daily energy: 2 of threshold 10 (20%)"]);
    fireEvent.click(screen.getByRole("button", { name: "Show the start of VT swarm in the seismogram" }));
    expect(ctx.jumpTo).toHaveBeenCalledWith(NOW - 30 * 60_000);
  });

  it("folds the thresholds section and remembers it", async () => {
    wrap(<AlertsPanel ctx={ctxOf()} />);
    const head = await screen.findByRole("button", { name: "Activity against the alert thresholds" });
    expect(head.getAttribute("aria-expanded")).toBe("true");
    expect(await screen.findAllByRole("meter")).toHaveLength(2);
    fireEvent.click(head);
    expect(head.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryAllByRole("meter")).toHaveLength(0);
    cleanup();
    wrap(<AlertsPanel ctx={ctxOf()} />);
    const again = await screen.findByRole("button", { name: "Activity against the alert thresholds" });
    expect(again.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(again);
    expect(await screen.findAllByRole("meter")).toHaveLength(2);
  });

  it("says so when nothing fires", async () => {
    routes["/api/events/v1/alerts"] = () => ({ alerts: [] });
    wrap(<AlertsPanel ctx={ctxOf()} />);
    expect(await screen.findByText("No alert is firing")).toBeTruthy();
  });
});

describe("RSAM and stations", () => {
  it("prefers the seismogram's stations", () => {
    const s = (st: string, loc = "RS") => ({ sid: `FDSN:XX_${st}_${loc}_U_X_Z`, network: "XX", station: st, location: loc, channel: "UXZ", kind: "scalar", sample_rate: 1, sensor: "" });
    expect(rsamStreams([s("ST01"), s("ST02"), s("ST03", "FI")], ["ST02"]).map((x) => x.station)).toEqual(["ST02"]);
    expect(rsamStreams([s("ST02"), s("ST01")], ["ST09"]).map((x) => x.station)).toEqual(["ST01", "ST02"]);
  });

  it("draws each station with whether it reports, and a keyboard press jumps to the peak", async () => {
    const ctx = ctxOf({ stations: ["ST01", "ST02"], follow: false });
    wrap(<TrendPanel ctx={ctx} />);
    const st01 = await screen.findByRole("button", { name: /RSAM of ST01/ });
    expect(screen.queryByText("ST03")).toBeNull();
    await waitFor(() => expect(screen.getByText("Station online")).toBeTruthy());
    expect(screen.getByText("Station offline")).toBeTruthy();
    fireEvent.click(st01, { detail: 0 });
    expect(ctx.jumpTo).toHaveBeenCalledWith(NOW - 2 * 3600_000);
  });
});

function Frame({ initial }: { initial?: Partial<PickerSettings> }) {
  const [settings, setState] = useState<PickerSettings>({ ...DEFAULT_SETTINGS, ...initial });
  const setSettings = (p: Partial<PickerSettings>) => setState((s) => ({ ...s, ...p }));
  const dock = useDock(settings, setSettings);
  const [accepted, setAccepted] = useState(0);
  useAcceptShortcut(true, () => setAccepted((n) => n + 1));
  const loc = useLocation();
  return (
    <div>
      <output data-testid="url">{loc.search}</output>
      <output data-testid="width">{settings.dockWidth}</output>
      <output data-testid="accepted">{accepted}</output>
      <button type="button">chart</button>
      <Dock
        open={dock.open}
        onToggle={dock.toggle}
        onClose={() => dock.setOpen(null)}
        width={settings.dockWidth}
        onWidth={(px) => setSettings({ dockWidth: px })}
        workspace={{ current: null }}
        ctx={{ ...ctxOf(), settings, setSettings, follow: settings.dockFollow }}
      />
    </div>
  );
}

describe("the side panel", () => {
  it("opens from the rail into the URL, as a labelled region; the open button closes it again", async () => {
    wrap(<Frame />, "/?event=e1");
    const rail = screen.getByRole("group", { name: "Side panels" });
    const btn = within(rail).getByRole("button", { name: "Alerts and activity" });
    expect(btn.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(btn);
    expect(screen.getByTestId("url").textContent).toBe("?event=e1&dock=alerts");
    expect(btn.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("region", { name: "Alerts and activity" })).toBeTruthy();
    fireEvent.click(btn);
    expect(screen.getByTestId("url").textContent).toBe("?event=e1");
    expect(screen.queryByRole("region")).toBeNull();
  });

  it("Escape inside it closes it and returns focus to its button; ] brings back the last one", async () => {
    wrap(<Frame />, "/?dock=events");
    const region = screen.getByRole("region", { name: "Events" });
    const hide = within(region).getByRole("button", { name: "Hide the panel (])" });
    hide.focus();
    fireEvent.keyDown(hide, { key: "Escape" });
    expect(screen.getByTestId("url").textContent).toBe("");
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Events");
    act(() => {
      fireEvent.keyDown(document.body, { key: "]" });
    });
    expect(screen.getByTestId("url").textContent).toBe("?dock=events");
    act(() => {
      fireEvent.keyDown(document.body, { key: "]" });
    });
    expect(screen.getByTestId("url").textContent).toBe("");
  });

  it("] is left alone while typing", () => {
    wrap(<Frame />, "/?dock=gallery");
    const input = document.createElement("input");
    document.body.append(input);
    fireEvent.keyDown(input, { key: "]" });
    expect(screen.getByTestId("url").textContent).toBe("?dock=gallery");
    input.remove();
  });

  it("the follow switch is shown for time-aware panels and remembered", async () => {
    wrap(<Frame />, "/?dock=gallery");
    const follow = screen.getByRole("button", { name: "Follow" });
    expect(follow.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(follow);
    expect(screen.getByRole("button", { name: "Follow" }).getAttribute("aria-pressed")).toBe("false");
  });

  it("the picker's A key does not act from inside the panel, but does elsewhere", () => {
    wrap(<Frame />, "/?dock=alerts");
    fireEvent.keyDown(screen.getByRole("button", { name: "chart" }), { key: "a" });
    expect(screen.getByTestId("accepted").textContent).toBe("1");
    fireEvent.keyDown(within(screen.getByRole("region", { name: "Alerts and activity" })).getByRole("button", { name: "Hide the panel (])" }), { key: "a" });
    expect(screen.getByTestId("accepted").textContent).toBe("1");
  });
});

describe("resizing the side panel", () => {
  it("steps with the arrows within bounds and resets on double-click", async () => {
    window.matchMedia = ((q: string) => ({ matches: true, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
    try {
      wrap(<Frame initial={{ dockWidth: 300 }} />, "/?dock=alerts");
      const sep = screen.getByRole("separator", { name: "Resize the side panel" });
      expect(sep.getAttribute("aria-valuenow")).toBe("300");
      fireEvent.keyDown(sep, { key: "ArrowLeft" });
      expect(screen.getByTestId("width").textContent).toBe("316");
      fireEvent.keyDown(sep, { key: "ArrowRight", shiftKey: true });
      expect(screen.getByTestId("width").textContent).toBe(String(DOCK_MIN));
      fireEvent.keyDown(sep, { key: "Home" });
      expect(screen.getByTestId("width").textContent).toBe("640");
      fireEvent.doubleClick(sep);
      expect(screen.getByTestId("width").textContent).toBe("360");
    } finally {
      delete (window as { matchMedia?: unknown }).matchMedia;
      window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
    }
  });
});
