import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ShellContext, type ShellContextValue } from "@openkaldera/app-sdk";
import { setLocale } from "@openkaldera/i18n";
import { liveFeedSchema, setToken } from "@openkaldera/sdk";
import { HealthPage } from "./HealthPage";
import { LiveVideo } from "./LiveVideo";

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });
const NOW = Date.now();
const FEEDS = [
  { id: "crater", site_id: "site-st01", label: "Crater, live", path: "live/crater", sub_path: "live/crater/sub", warm: true, warm_held: true, jitter_ms: 500, hls: true, state: { ready: true, viewers: 1, kbps: 1100 } },
  { id: "alpha", site_id: "site-pos", label: "Alpha view", path: "live/alpha", warm: false, warm_held: false, jitter_ms: 500, hls: false, state: { ready: false, viewers: 0 } },
];
const HEALTH = {
  window_hours: 24,
  offline_warn_minutes: 10,
  keyframe_limit_ms: 2000,
  feeds: [
    { id: "crater", warm: true, warm_held: true, kbps: 1100, sub_kbps: 250, offline_since: null, sessions: 12, failed: 0, first_frame_p50_ms: 240, first_frame_p95_ms: 900, warm_first_frame_p50_ms: 240, cold_first_frame_p50_ms: null,
      stalls_per_min: 0.1, freeze_pct: 0.4, rtt_ms: 35, fps: 5, width: 1280, height: 720, keyframe_ms: 1000, keyframe_slow: false, hls_sessions: 2 },
    { id: "alpha", warm: false, warm_held: false, kbps: 800, sub_kbps: null, offline_since: new Date(NOW - 15 * 60_000).toISOString(), sessions: 3, failed: 1, first_frame_p50_ms: 3100, first_frame_p95_ms: 4200,
      warm_first_frame_p50_ms: null, cold_first_frame_p50_ms: 3100, stalls_per_min: 1.5, freeze_pct: 6, rtt_ms: 420, fps: 5, width: 640, height: 360, keyframe_ms: 4000, keyframe_slow: true, hls_sessions: 0 },
  ],
};

function stub(allowed: string[]) {
  const writes: { method: string; path: string; body: unknown }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const u = new URL(input, "http://x");
      if (u.pathname === "/api/iam/v1/me/permissions")
        return json({ results: u.searchParams.getAll("resource").flatMap((resource) => u.searchParams.getAll("permission").map((permission) => ({ resource, permission, allowed: allowed.includes(permission) }))) });
      if (init?.method === "PUT") {
        const body = JSON.parse(String(init.body));
        writes.push({ method: "PUT", path: u.pathname, body });
        return json({ ...body, updated_by: "admin" });
      }
      if (u.pathname === "/api/live/v1/feeds/health") return json(HEALTH);
      if (u.pathname === "/api/live/v1/feeds") return json({ feeds: FEEDS, relay: "ok", player: { page_sessions: 6, grace_seconds: 10 } });
      if (u.pathname === "/api/live/v1/settings") return json({ warm_per_site: 2, offline_warn_minutes: 10, page_sessions: 6 });
      if (u.pathname === "/api/data/v1/segments/streams") return json({ streams: [] });
      if (u.pathname === "/api/data/v1/segments/content") return new Response(new Blob(["x"], { type: "image/jpeg" }));
      if (u.pathname === "/api/registry/v1/network")
        return json({ sites: [{ id: "site-st01", kind: "station", code: "ST01", display_name: "Station 1" }, { id: "site-pos", kind: "post", display_name: "Pos Alpha" }], assets: [], stations: [], links: [] });
      return json({ error: "not found" }, 404);
    }),
  );
  return writes;
}

function mount(ui: React.ReactNode, notify = vi.fn()) {
  const shell = { app: { id: "cameras", basePath: "/cameras" }, user: { subject: "admin", principal: "user:admin" }, navigate: vi.fn(), notify } as unknown as ShellContextValue;
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ShellContext.Provider value={shell}>
        <MemoryRouter initialEntries={["/cameras/health"]}>
          <Routes>
            <Route path="*" element={ui} />
          </Routes>
        </MemoryRouter>
      </ShellContext.Provider>
    </QueryClientProvider>,
  );
  return notify;
}

beforeEach(() => {
  setToken("test");
  setLocale("en");
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:still", revokeObjectURL: () => {} }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("live feed health", () => {
  it("shows each feed's first picture, stalls, link and key frames, with guidance for slow key frames and offline feeds", async () => {
    stub(["live.settings.read"]);
    mount(<HealthPage />);
    const table = await screen.findByRole("table");
    const rows = within(table).getAllByRole("row");
    expect(rows).toHaveLength(3);
    expect(within(rows[1]!).getByText("Always on")).toBeTruthy();
    expect(within(rows[1]!).getByText("1,100 kbit/s")).toBeTruthy();
    expect(within(rows[1]!).getByText("median 0.2 s, 95% within 0.9 s")).toBeTruthy();
    expect(within(rows[2]!).getByText("Every 4 s: slow")).toBeTruthy();
    expect(within(rows[2]!).getByText(/Set the camera's I-frame \(GOP\) interval to 1 s/)).toBeTruthy();
    expect(within(rows[2]!).getByText("No picture for 15 minutes")).toBeTruthy();
    expect(screen.getByText("1,350 kbit/s all the time")).toBeTruthy();
    expect(await screen.findByText("Only platform operators change these.")).toBeTruthy();
    expect((screen.getByLabelText("Videos per page") as HTMLInputElement).disabled).toBe(true);
  });

  it("lets a platform operator change the live settings", async () => {
    const writes = stub(["live.settings.read", "live.settings.update"]);
    const notify = mount(<HealthPage />);
    const input = (await screen.findByLabelText("Always-on cameras per place")) as HTMLInputElement;
    await waitFor(() => expect(input.disabled).toBe(false));
    fireEvent.change(input, { target: { value: "3" } });
    fireEvent.click(screen.getByRole("button", { name: "Save settings" }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]).toMatchObject({ path: "/api/live/v1/settings", body: { warm_per_site: 3, offline_warn_minutes: 10, page_sessions: 6 } });
    await waitFor(() => expect(notify).toHaveBeenCalledWith(expect.objectContaining({ header: "Live settings saved" })));
  });
});

describe("live video", () => {
  it("shows the newest still at once, with its age, while the video connects", async () => {
    stub([]);
    const feed = liveFeedSchema.parse(FEEDS[0]);
    mount(<LiveVideo feed={feed} quality="main" on still={{ sid: "S", sha256: "a".repeat(64), start: new Date(NOW - 90_000).toISOString() }} now={NOW} label="Live video from Crater" />);
    expect(await screen.findByAltText("Latest still from Crater, live")).toBeTruthy();
    expect(screen.getByText(/^Still .* · 90 secs behind$/)).toBeTruthy();
    expect(screen.getByLabelText("Live video from Crater").className).toContain("opacity-0");
  });
});
