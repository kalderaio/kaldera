import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ShellContext, type ShellContextValue } from "@openkaldera/app-sdk";
import { setLocale } from "@openkaldera/i18n";
import { setToken } from "@openkaldera/sdk";
import { StoragePage } from "../storage/StoragePage";
import { CLIP_SID, recordingsApi } from "./fixtures";
import { RecordingsPage } from "./RecordingsPage";
import { RetentionPage } from "./RetentionPage";

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });
const GB = 1_000_000_000;
const STREAMS = [
  { sid: "FDSN:XX_ST01_CM_Y_I_V", network: "XX", station: "ST01", kind: "image", format: "jpeg", segment_seconds: 60, sensor: "Crater camera", files: 1000, bytes: 30 * GB, files_24h: 1440, bytes_24h: GB, latest: null, first: null },
  { sid: "FDSN:XX_ST01_CT_Y_I_T", network: "XX", station: "ST01", kind: "image", format: "jpeg", segment_seconds: 60, sensor: "Thermal camera", files: 1000, bytes: 30 * GB, files_24h: 1440, bytes_24h: GB, latest: null, first: null },
  { sid: CLIP_SID, network: "XX", station: "ST01", kind: "video", format: "mp4", segment_seconds: 300, sensor: "Crater video", files: 500, bytes: 270 * GB, files_24h: 288, bytes_24h: 9 * GB, latest: null, first: null },
];

function stub(allowed: string[]) {
  const writes: { method: string; path: string; body: unknown }[] = [];
  const reads: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const u = new URL(input, "http://x");
      if (u.pathname === "/api/iam/v1/me/permissions")
        return json({ results: u.searchParams.getAll("resource").flatMap((resource) => u.searchParams.getAll("permission").map((permission) => ({ resource, permission, allowed: allowed.includes(permission) }))) });
      if (init?.method && init.method !== "GET") {
        const body = init.body ? JSON.parse(String(init.body)) : null;
        writes.push({ method: init.method, path: u.pathname, body });
        if (u.pathname.endsWith("/rules")) return json({ ...body, updated_by: "user:admin", updated_at: new Date().toISOString() });
        if (init.method === "DELETE" && u.pathname.includes("/retention/")) return new Response(null, { status: 204 });
        if (u.pathname.includes("/retention/")) return json({ sid: decodeURIComponent(u.pathname.split("/").pop()!), ...body, updated_by: "user:admin", updated_at: new Date().toISOString() });
        if (u.pathname.includes("/deletions/")) return json({ ...(await (recordingsApi("/api/live/v1/recordings/deletions")!.json() as Promise<{ deletions: object[] }>)).deletions[0], state: "cancelled" });
        const clip = (await (recordingsApi("/api/live/v1/recordings/clips")!.json() as Promise<{ clips: object[] }>)).clips[0];
        return json({ ...clip, ...(body ?? {}), state: init.method === "DELETE" ? "cancelled" : "queued" });
      }
      reads.push(u.pathname + u.search);
      const r = recordingsApi(u.pathname + u.search);
      if (r) return r;
      if (u.pathname === "/api/data/v1/segments/streams") return json({ streams: STREAMS });
      if (u.pathname === "/api/data/v1/segments/usage") {
        const day = Math.floor(Date.now() / 86_400_000) * 86_400_000;
        const buckets = Array.from({ length: 29 }, (_, i) => ({ start: new Date(day - (i + 1) * 86_400_000).toISOString(), files: 10, bytes: GB }));
        return json({ bucket_s: 86400, streams: u.searchParams.getAll("sid").map((sid) => ({ sid, files: 290, bytes: 29 * GB, buckets })) });
      }
      return json({ error: "not found" }, 404);
    }),
  );
  return { writes, reads };
}

function mount(ui: React.ReactNode, notify = vi.fn()) {
  const shell = { app: { id: "cameras", basePath: "/cameras" }, user: { subject: "admin", principal: "user:admin" }, navigate: vi.fn(), notify } as unknown as ShellContextValue;
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ShellContext.Provider value={shell}>
        <MemoryRouter initialEntries={["/cameras/x"]}>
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
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("recordings", () => {
  it("draws each station's buffer and lists the clip requests, read only for a viewer", async () => {
    stub(["live.recordings.read"]);
    mount(<RecordingsPage />);
    expect(await screen.findByRole("img", { name: "Crater video: recordings cover 40% of the window, 4 gaps, 4 clips asked" })).toBeTruthy();
    expect(screen.getByRole("img", { name: "XX_POS1_CV_Y_V_V: recordings cover 97% of the window, 1 gap, 1 clip asked" })).toBeTruthy();
    expect(screen.getByText("NVR login refused (HTTP 401)")).toBeTruthy();
    const table = await screen.findByRole("table", { name: "Clip requests" });
    const rows = within(table).getAllByRole("row");
    expect(rows).toHaveLength(6);
    expect(within(rows[2]!).getByText("Uploading")).toBeTruthy();
    expect(within(rows[2]!).getByText(/^3 of 5 files · /)).toBeTruthy();
    expect(within(rows[3]!).getByRole("link", { name: /^Open the clip of Crater video/ }).getAttribute("href")).toMatch(/^\/cameras\/camera\/FDSN%3AXX_ST01_CV_Y_V_V\?day=\d{4}-\d\d-\d\d&hour=\d+$/);
    expect(screen.queryByRole("button", { name: "Request clip" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Cancel the clip/ })).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: /^Problems/ }));
    expect(within(table).getAllByRole("row")).toHaveLength(2);
  });

  it("translates a clip's state reason and keeps the station's text on hover", async () => {
    setLocale("id");
    stub(["live.recordings.read"]);
    mount(<RecordingsPage />);
    const why = await screen.findByText("Rentang sudah terhapus dari penyangga karena terlalu lama");
    expect(why.getAttribute("title")).toBe("the window has aged out of the buffer");
    expect(screen.queryByText("the window has aged out of the buffer")).toBeNull();
  });

  it("lets a contributor request a clip, checking the window, and cancel one", async () => {
    const { writes } = stub(["live.recordings.read", "live.recordings.request"]);
    const notify = mount(<RecordingsPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Request clip" }));
    const dialog = screen.getByRole("dialog", { name: "Request a clip" });
    expect(within(dialog).queryByRole("checkbox", { name: /Keep permanently/ })).toBeNull();
    fireEvent.change(within(dialog).getByLabelText("From"), { target: { value: "2026-12-01T10:00" } });
    fireEvent.change(within(dialog).getByLabelText("To"), { target: { value: "2026-12-01T12:00" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Request clip" }));
    expect(await within(dialog).findByText("A clip is at most one hour.")).toBeTruthy();
    fireEvent.change(within(dialog).getByLabelText("To"), { target: { value: "2026-12-01T10:20" } });
    fireEvent.change(within(dialog).getByLabelText("Note"), { target: { value: "ash plume" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Request clip" }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]).toEqual({ method: "POST", path: "/api/live/v1/recordings/clips", body: { sid: "FDSN:XX_POS1_CV_Y_V_V", from: new Date(2026, 11, 1, 10).toISOString(), to: new Date(2026, 11, 1, 10, 20).toISOString(), keep: false, note: "ash plume" } });
    await waitFor(() => expect(notify).toHaveBeenCalledWith(expect.objectContaining({ type: "success" })));
    fireEvent.click(screen.getAllByRole("button", { name: /^Cancel the clip of Crater video/ })[0]!);
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(writes[1]).toMatchObject({ method: "DELETE", path: "/api/live/v1/recordings/clips/c-4" });
  });

  it("lets an operator pin a clip", async () => {
    const { writes } = stub(["live.recordings.read", "live.recordings.request", "live.recordings.manage"]);
    mount(<RecordingsPage />);
    const pin = (await screen.findAllByRole("button", { name: /^Keep the clip of Crater video/ }))[0]!;
    await waitFor(() => expect(pin.getAttribute("aria-pressed")).toBe("false"));
    fireEvent.click(pin);
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]).toEqual({ method: "PUT", path: "/api/live/v1/recordings/clips/c-4/keep", body: { keep: true } });
  });
});

describe("retention", () => {
  it("shows the class defaults, each camera's values and the rules, read only for a viewer", async () => {
    stub(["live.recordings.read"]);
    mount(<RetentionPage />);
    expect(await screen.findByText("cold storage after 7 days · deleted after 90 days")).toBeTruthy();
    expect(screen.getByText("cold storage after 30 days · kept permanently")).toBeTruthy();
    const table = screen.getByRole("table", { name: "Per camera" });
    const thermal = within(table).getByText("Thermal camera").closest("tr")!;
    expect(within(thermal).getByText("set for this camera")).toBeTruthy();
    expect(within(thermal).getAllByText("30 days")).toHaveLength(2);
    expect(screen.queryByRole("button", { name: /^Change retention/ })).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "Clip triggers" }));
    expect(await screen.findByText(/^VT, MP, magnitude 2 or more at volcano1: 60 s before to 240 s after, from Crater video\.$/)).toBeTruthy();
    expect(screen.getByText("Only platform operators change these.")).toBeTruthy();
    fireEvent.click(screen.getByRole("tab", { name: "Retention actions" }));
    expect(await screen.findByRole("table", { name: "Retention actions" })).toBeTruthy();
  });

  it("lets an operator change and reset a camera, edit rules and cancel a deletion", async () => {
    const { writes, reads } = stub(["live.recordings.read", "live.recordings.manage"]);
    const notify = mount(<RetentionPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Change retention of Crater video" }));
    const del = screen.getByRole("textbox", { name: "Days before Crater video is deleted" });
    fireEvent.change(del, { target: { value: "3" } });
    expect(screen.getByText("Cold storage must come before deletion.")).toBeTruthy();
    fireEvent.change(del, { target: { value: "60" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]).toEqual({ method: "PUT", path: `/api/live/v1/recordings/retention/${encodeURIComponent(CLIP_SID)}`, body: { cold_after_days: null, delete_after_days: 60 } });

    fireEvent.click(screen.getByRole("button", { name: "Reset Thermal camera to the class default" }));
    await waitFor(() => expect(writes).toHaveLength(2));
    expect(writes[1]).toMatchObject({ method: "DELETE", path: "/api/live/v1/recordings/retention/FDSN%3AXX_ST01_CT_Y_I_T" });

    fireEvent.click(screen.getByRole("tab", { name: "Clip triggers" }));
    fireEvent.click(screen.getByRole("button", { name: "Add rule" }));
    fireEvent.click(screen.getByRole("tab", { name: "Retention actions" }));
    fireEvent.click(screen.getByRole("tab", { name: "Clip triggers" }));
    fireEvent.click(screen.getByRole("button", { name: "Save rules" }));
    expect(await screen.findByText("Choose at least one camera.")).toBeTruthy();
    expect(screen.getByText("Choose a volcano.")).toBeTruthy();
    expect(writes).toHaveLength(2);
    const rule3 = screen.getByRole("group", { name: "Rule 3" });
    fireEvent.change(within(rule3).getByRole("textbox", { name: "Volcano" }), { target: { value: "volcano1" } });
    fireEvent.click(within(rule3).getByRole("button", { name: /^Cameras/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Crater video" }));
    fireEvent.click(screen.getByRole("button", { name: "Save rules" }));
    await waitFor(() => expect(writes).toHaveLength(3));
    const saved = (writes[2]!.body as { rules: { volcano: string; sids: string[]; source: string }[] }).rules;
    expect(saved).toHaveLength(3);
    expect(saved[2]).toMatchObject({ volcano: "volcano1", sids: [CLIP_SID], source: "seismic", pre_seconds: 60, post_seconds: 240 });

    fireEvent.click(screen.getByRole("tab", { name: "Retention actions" }));
    const actions = await screen.findByRole("table", { name: "Retention actions" });
    fireEvent.click(within(actions).getAllByRole("button", { name: /^Cancel the action on/ })[0]!);
    await waitFor(() => expect(writes).toHaveLength(4));
    expect(writes[3]).toMatchObject({ method: "POST", path: "/api/live/v1/recordings/deletions/d-1/cancel" });
    fireEvent.click(screen.getByRole("radio", { name: "Kept" }));
    await waitFor(() => expect(reads).toContain("/api/live/v1/recordings/deletions?state=kept&limit=500"));
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ header: "Retention action cancelled" }));
  });
});

describe("storage projection", () => {
  it("shows the cameras' share and when the store fills", async () => {
    stub(["live.recordings.read"]);
    mount(<StoragePage />);
    expect(await screen.findByText("25%")).toBeTruthy();
    expect(screen.getByText("of 1.3 TB stored on the platform")).toBeTruthy();
    expect(await screen.findByText("Projected recording store")).toBeTruthy();
    expect(screen.getByRole("img", { name: /^Projected use of 2 TB: (Full around|Not full within)/ })).toBeTruthy();
    expect(screen.getByText(/^Camera recordings level off at about /)).toBeTruthy();
  });
});
