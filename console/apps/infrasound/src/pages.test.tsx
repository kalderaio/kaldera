import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ShellContext, type ShellContextValue } from "@openkaldera/app-sdk";
import { setLocale } from "@openkaldera/i18n";
import { setToken } from "@openkaldera/sdk";
import { infrasoundApi, settingsEntry } from "./test/fixtures";
import { OverviewPage } from "./OverviewPage";
import { SettingsPage } from "./SettingsPage";

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });
const VIEWER = ["infrasound.arrays.read", "infrasound.dome.read", "infrasound.settings.read"];
const REVIEWER = [...VIEWER, "infrasound.settings.update", "infrasound.cameras.update"];

function stub(allowed: string[], put?: (body: { version: number; doc: unknown }) => Response) {
  const writes: { method: string; path: string; body: unknown }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const u = new URL(input, "http://x");
      if (u.pathname === "/api/iam/v1/me/permissions")
        return json({ results: u.searchParams.getAll("resource").flatMap((resource) => u.searchParams.getAll("permission").map((permission) => ({ resource, permission, allowed: allowed.includes(permission) }))) });
      if (init?.method && init.method !== "GET") {
        const body = init.body ? JSON.parse(String(init.body)) : null;
        writes.push({ method: init.method, path: u.pathname, body });
        return put ? put(body) : json({ error: "not in this test" }, 409);
      }
      return infrasoundApi(u.pathname + u.search) ?? json({ error: "not found" }, 404);
    }),
  );
  return { writes };
}

function mount(el: ReactNode, notify = vi.fn()) {
  const shell = { app: { id: "infrasound", basePath: "/infrasound" }, user: { subject: "admin@kaldera.local", principal: "user:admin@kaldera.local" }, navigate: vi.fn(), notify } as unknown as ShellContextValue;
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ShellContext.Provider value={shell}>
        <MemoryRouter initialEntries={["/infrasound"]}>
          <Routes>
            <Route path="*" element={el} />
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
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("overview", () => {
  it("draws the array, the back-azimuth plot, the rays, the alarm and the detections", async () => {
    stub(VIEWER);
    mount(<OverviewPage />);
    expect(await screen.findByRole("heading", { name: "Infrasound arrays" }, { timeout: 8000 })).toBeTruthy();
    expect(await screen.findByRole("img", { name: /5 elements across [\d,]+ m; the vent is at 47° and 4\.5 km/ })).toBeTruthy();
    expect(await screen.findByRole("img", { name: /^\d+ windows, \d+ coherent, [1-9]\d* detections$/ }, { timeout: 8000 })).toBeTruthy();
    expect(screen.getByText("Watch")).toBeTruthy();
    const table = await screen.findByRole("table");
    const link = within(table).getAllByRole("link")[0]!;
    expect(link.getAttribute("href")).toBe("/picker/events/ev-0");
    expect(within(table).getAllByText("Explosion").length).toBeGreaterThan(0);
  });

  it("narrows the plot when a shorter range is chosen", async () => {
    stub(VIEWER);
    mount(<OverviewPage />);
    const before = await screen.findByRole("img", { name: /windows, .* detections$/ }, { timeout: 8000 });
    const n6 = Number(before.getAttribute("aria-label")!.match(/(\d+) detections/)![1]);
    fireEvent.click(screen.getByRole("radio", { name: "1 h" }));
    await waitFor(() => expect(screen.getByRole("radio", { name: "1 h" }).getAttribute("aria-checked")).toBe("true"));
    await waitFor(() => expect(Number(screen.getByRole("img", { name: /windows, .* detections$/ }).getAttribute("aria-label")!.match(/(\d+) detections/)![1])).toBeLessThanOrEqual(n6));
  });
});

describe("settings", () => {
  it("lets a viewer read the arrays but change nothing", async () => {
    stub(VIEWER);
    mount(<SettingsPage />);
    const id = await screen.findByLabelText("Element 1: Station", undefined, { timeout: 8000 });
    expect((id as HTMLInputElement).value).toBe("XX.IS01");
    await waitFor(() => expect((id as HTMLInputElement).disabled).toBe(true));
    fireEvent.click(screen.getByRole("tab", { name: "Processing and alarm" }));
    expect((screen.getByLabelText("Window (s)") as HTMLInputElement).disabled).toBe(true);
  });

  it("saves a reviewer's change with the version edited", async () => {
    const { writes } = stub(REVIEWER, (b) => json({ ...settingsEntry(Date.now()), version: b.version + 1, doc: b.doc }));
    const notify = mount(<SettingsPage />);
    fireEvent.click(await screen.findByRole("tab", { name: "Processing and alarm" }, { timeout: 8000 }));
    const w = (await screen.findByLabelText("Window (s)", undefined, { timeout: 8000 })) as HTMLInputElement;
    await waitFor(() => expect(w.disabled).toBe(false));
    fireEvent.change(w, { target: { value: "30" } });
    fireEvent.click(await screen.findByRole("button", { name: "Save" }));
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]!.method).toBe("PUT");
    expect(writes[0]!.path).toBe("/api/infrasound/v1/settings/vol1");
    const body = writes[0]!.body as { version: number; doc: { processing: { window_s: number; band_hz: number[] } } };
    expect(body.version).toBe(3);
    expect(body.doc.processing.window_s).toBe(30);
    expect(body.doc.processing.band_hz).toEqual([0.5, 5]);
    await waitFor(() => expect(notify).toHaveBeenCalledWith(expect.objectContaining({ type: "success" })));
  });

  it("reports a conflict when someone saved first", async () => {
    stub(REVIEWER, () => json({ error: "version 3 is not current (4 is)" }, 409));
    const notify = mount(<SettingsPage />);
    fireEvent.click(await screen.findByRole("tab", { name: "Processing and alarm" }, { timeout: 8000 }));
    const w = (await screen.findByLabelText("Window (s)", undefined, { timeout: 8000 })) as HTMLInputElement;
    await waitFor(() => expect(w.disabled).toBe(false));
    fireEvent.change(w, { target: { value: "30" } });
    fireEvent.click(await screen.findByRole("button", { name: "Save" }));
    await waitFor(() => expect(notify).toHaveBeenCalledWith(expect.objectContaining({ type: "error", header: "Not saved" })));
  });
});
