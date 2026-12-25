import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ShellContext, type ShellContextValue } from "@openkaldera/app-sdk";
import { setLocale } from "@openkaldera/i18n";
import { setToken } from "@openkaldera/sdk";
import demo from "../../../../src/test/fixtures/demo.json";
import { DomePage } from "./DomePage";
import { camera, domeApi, TRACKED, UNTRACKED } from "./fixtures";

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });
const VIEWER = ["infrasound.dome.read"];
const REVIEWER = [...VIEWER, "infrasound.cameras.update"];
type Write = { method: string; path: string; search: string; body: unknown };

function stub(allowed: string[], opts: { tracked?: boolean; write?: (w: Write) => Response } = {}) {
  const writes: Write[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const u = new URL(input, "http://x");
      if (u.pathname === "/api/iam/v1/me/permissions")
        return json({ results: u.searchParams.getAll("resource").flatMap((resource) => u.searchParams.getAll("permission").map((permission) => ({ resource, permission, allowed: allowed.includes(permission) }))) });
      if (init?.method && init.method !== "GET") {
        const w = { method: init.method, path: decodeURIComponent(u.pathname), search: u.search, body: init.body ? JSON.parse(String(init.body)) : null };
        writes.push(w);
        return opts.write ? opts.write(w) : json({ error: "not in this test" }, 500);
      }
      if (u.pathname === "/api/registry/v1/network") return json((demo as Record<string, unknown>)["/api/registry/v1/network"]);
      if (u.pathname === "/api/data/v1/segments/streams")
        return json({
          streams: [TRACKED, UNTRACKED].map((sid, i) => ({ sid, network: "XX", station: "ST01", kind: "image", format: "jpeg", segment_seconds: 30, sensor: "", files: 10, bytes: 1, files_24h: 1, bytes_24h: 1, latest: { start: new Date(Date.now() - 60_000).toISOString(), sha256: String(i + 1).padStart(64, "a"), size: 1 } })),
        });
      if (u.pathname === "/api/data/v1/segments/content") return new Response(new Blob(["x"], { type: "image/jpeg" }));
      return domeApi(u.pathname + u.search, { tracked: opts.tracked }) ?? json({ error: "not found" }, 404);
    }),
  );
  return { writes };
}

function mount(path = "/cameras/dome", notify = vi.fn()) {
  const shell = { app: { id: "cameras", basePath: "/cameras" }, user: { subject: "admin@kaldera.local", principal: "user:admin@kaldera.local" }, navigate: vi.fn(), notify } as unknown as ShellContextValue;
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ShellContext.Provider value={shell}>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="*" element={<DomePage />} />
          </Routes>
        </MemoryRouter>
      </ShellContext.Provider>
    </QueryClientProvider>,
  );
  return notify;
}

/** The still loads at 1920 × 1080, so the outlines can be placed. */
async function loadStill() {
  const img = (await screen.findByAltText(/^Latest still from Crater camera/, undefined, { timeout: 8000 })) as HTMLImageElement;
  Object.defineProperty(img, "naturalWidth", { value: 1920 });
  Object.defineProperty(img, "naturalHeight", { value: 1080 });
  fireEvent.load(img);
}

beforeEach(() => {
  setToken("test");
  setLocale("en");
  localStorage.clear();
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:still", revokeObjectURL: () => {} }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("dome view", () => {
  it("shows a viewer the still with the foot, regions and outlines, the tiles and charts, and nothing to change", async () => {
    stub(VIEWER);
    mount();
    await loadStill();
    const still = await screen.findByRole("group", { name: /The dome's foot, 2 regions and 8 dome outlines over the still/ }, { timeout: 8000 });
    expect(within(still).getByText("South gully")).toBeTruthy();
    expect(await screen.findByRole("img", { name: /^Volume change over \d+ profiles/ })).toBeTruthy();
    expect(await screen.findByRole("img", { name: /camera rockfalls and \d+ seismic over 168 hours/ })).toBeTruthy();
    expect(await screen.findByRole("img", { name: "6 detections across 2 regions over the range" })).toBeTruthy();
    const table = screen.getByRole("table", { name: "Detections (6)" });
    expect(within(table).getAllByRole("link", { name: "ROCKFALL" })).toHaveLength(2);
    expect(within(table).getAllByText(/hot px$/)).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Summit" }));
    expect(screen.getByRole("table", { name: "Detections (2)" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Foot start/ })).toBeNull();
    expect((screen.getByLabelText("Start x (%)") as HTMLInputElement).disabled).toBe(true);
    const stop = screen.getByRole("button", { name: "Stop tracking" });
    expect(stop.getAttribute("aria-disabled") === "true" || (stop as HTMLButtonElement).disabled).toBe(true);
  });

  it("moves the foot with the keyboard and saves it with the version edited", async () => {
    const { writes } = stub(REVIEWER, { write: (w) => json({ ...camera(Date.now()), ...(w.body as object), version: 5 }) });
    const notify = mount();
    await loadStill();
    const start = await screen.findByRole("button", { name: /^Foot start, 30% across/ }, { timeout: 8000 });
    fireEvent.keyDown(start, { key: "ArrowRight", shiftKey: true });
    fireEvent.keyDown(start, { key: "ArrowUp" });
    expect((screen.getByLabelText("Start x (%)") as HTMLInputElement).value).toBe("31");
    expect(screen.getByText("2 changes not saved")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]).toMatchObject({ method: "PUT", path: `/api/infrasound/v1/cameras/${TRACKED}` });
    const body = writes[0]!.body as { version: number; baseline: { x0: number; y0: number }; rois: unknown[] };
    expect(body.version).toBe(4);
    expect(body.baseline.x0).toBeCloseTo(0.31, 6);
    expect(body.baseline.y0).toBeCloseTo(0.719, 6);
    expect(body.rois).toHaveLength(2);
    expect(Object.keys(body)).not.toContain("updated_by");
    await waitFor(() => expect(notify).toHaveBeenCalledWith(expect.objectContaining({ type: "success", header: "Saved as version 5" })));
  });

  it("draws a new region by dragging over the still and edits it by number", async () => {
    stub(REVIEWER);
    mount();
    await loadStill();
    fireEvent.click(await screen.findByRole("button", { name: "Add region" }, { timeout: 8000 }));
    const svg = screen.getByRole("group", { name: /over the still/ });
    act(() => {
      fireEvent.pointerDown(svg, { clientX: 64, clientY: 36, pointerId: 1 });
      fireEvent.pointerMove(svg, { clientX: 192, clientY: 180, pointerId: 1 });
      fireEvent.pointerUp(svg, { clientX: 192, clientY: 180, pointerId: 1 });
    });
    const x = (await screen.findByLabelText("r1: x")) as HTMLInputElement;
    expect(x.value).toBe("10");
    expect((screen.getByLabelText("r1: Width") as HTMLInputElement).value).toBe("20");
    fireEvent.change(screen.getByLabelText("r1: Kind"), { target: { value: "incandescence" } });
    expect((screen.getByLabelText("r1: Kind") as HTMLSelectElement).value).toBe("incandescence");
    expect(screen.getByRole("group", { name: /3 regions/ })).toBeTruthy();
  });

  it("asks to reload when someone else saved first", async () => {
    stub(REVIEWER, { write: () => json({ error: "camera changed: version 5 is current" }, 409) });
    mount();
    const label = (await screen.findByLabelText("Label", undefined, { timeout: 8000 })) as HTMLInputElement;
    await waitFor(() => expect(label.disabled).toBe(false));
    fireEvent.change(label, { target: { value: "Crater camera west" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Someone else saved this camera first")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    await waitFor(() => expect(screen.queryByText("Someone else saved this camera first")).toBeNull());
  });

  it("stops tracking only after confirming, with the current version", async () => {
    const { writes } = stub(REVIEWER, { write: () => new Response(null, { status: 204 }) });
    const notify = mount();
    const stop = await screen.findByRole("button", { name: "Stop tracking" }, { timeout: 8000 });
    await waitFor(() => expect(stop.getAttribute("aria-disabled")).toBeNull());
    fireEvent.click(stop);
    const dialog = await screen.findByRole("alertdialog", { name: "Stop tracking Crater camera?" });
    expect(writes).toHaveLength(0);
    fireEvent.click(within(dialog).getByRole("button", { name: "Stop tracking" }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]).toMatchObject({ method: "DELETE", path: `/api/infrasound/v1/cameras/${TRACKED}`, search: "?version=4" });
    await waitFor(() => expect(notify).toHaveBeenCalledWith(expect.objectContaining({ type: "success", header: "Tracking stopped" })));
  });

  it("starts tracking a still stream with version 0", async () => {
    const { writes } = stub(REVIEWER, { write: (w) => json({ ...camera(Date.now()), ...(w.body as object), sid: UNTRACKED, version: 1 }, 201) });
    mount(`/cameras/dome?sid=${encodeURIComponent(UNTRACKED)}`);
    expect(await screen.findByRole("heading", { name: "Not tracked yet" }, { timeout: 8000 })).toBeTruthy();
    const go = screen.getByRole("button", { name: "Start tracking" });
    await waitFor(() => expect((go as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(go);
    await waitFor(() => expect(writes).toHaveLength(1));
    const body = writes[0]!.body as { version: number; volcano: string; kind: string; sky: string };
    expect(writes[0]!.path).toBe(`/api/infrasound/v1/cameras/${UNTRACKED}`);
    expect(body.version).toBe(0);
    expect(body.volcano).toBeTruthy();
    expect(body).toMatchObject({ kind: "thermal", sky: "dark" });
  });

  it("shows nothing to pick when no camera sends stills", async () => {
    stub(VIEWER);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        const u = new URL(input, "http://x");
        if (u.pathname === "/api/infrasound/v1/cameras") return json({ cameras: [], streams: [] });
        if (u.pathname === "/api/iam/v1/me/permissions") return json({ results: [] });
        return json({ streams: [] });
      }),
    );
    mount();
    expect(await screen.findByText("No still cameras", undefined, { timeout: 8000 })).toBeTruthy();
  });
});
