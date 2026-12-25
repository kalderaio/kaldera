import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ShellContext, type ShellContextValue } from "@openkaldera/app-sdk";
import { setLocale } from "@openkaldera/i18n";
import { setToken } from "@openkaldera/sdk";
import "./mock";
import { resetDeformationMock } from "./mock";
import { EventsPage } from "./events/EventsPage";
import { GnssPage } from "./gnss/GnssPage";
import { OverviewPage } from "./overview/OverviewPage";
import { SourcePage } from "./source/SourcePage";
import { SurveysPage } from "./surveys/SurveysPage";

const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200, headers: { "Content-Type": "application/json" } });
const ANALYST = ["deformation.solutions.read", "deformation.annotations.update", "deformation.surveys.record", "deformation.models.run"];
const VIEWER = ["deformation.solutions.read"];

/** The platform's own services answer through fetch; the deformation service is the registered mock. */
function stub(allowed: string[]) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) => {
      const u = new URL(input, "http://x");
      if (u.pathname === "/api/iam/v1/me/permissions")
        return json({ results: u.searchParams.getAll("resource").flatMap((resource) => u.searchParams.getAll("permission").map((permission) => ({ resource, permission, allowed: allowed.includes(permission) }))) });
      return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
    }),
  );
}

function mount(path: string, el: ReactNode) {
  const notify = vi.fn();
  const shell = { app: { id: "deformation", basePath: "/deformation" }, user: { subject: "analyst@kaldera.local", principal: "user:analyst@kaldera.local" }, navigate: vi.fn(), notify } as unknown as ShellContextValue;
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ShellContext.Provider value={shell}>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="*" element={el} />
          </Routes>
        </MemoryRouter>
      </ShellContext.Provider>
    </QueryClientProvider>,
  );
  return { notify };
}

beforeEach(() => {
  setToken("test");
  setLocale("en");
  resetDeformationMock();
  sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("deformation pages", () => {
  it("answers the overview question first, with the numbers and the velocities", async () => {
    stub(VIEWER);
    mount("/deformation", <OverviewPage />);
    expect(await screen.findByText("Inflating", {}, { timeout: 5000 })).toBeTruthy();
    expect(screen.getByText("Fastest uplift")).toBeTruthy();
    const table = await screen.findByRole("table", { name: "Station velocities" });
    expect(within(table).getByText("ST01")).toBeTruthy();
    expect(screen.getByText(/ST06 is late/)).toBeTruthy();
  });

  it("compares stations on the GNSS page and keeps the choice in the address", async () => {
    stub(VIEWER);
    mount("/deformation/gnss?stations=ST01", <GnssPage />);
    expect(await screen.findByText("ST01 velocity", {}, { timeout: 5000 })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^Stations: ST01/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: "ST03" }));
    expect(await screen.findByText("ST03 velocity")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Mark event" })).toBeNull();
    expect(screen.getAllByText(/PRIDE PPP-AR/).length).toBeGreaterThan(0);
  });

  it("lets an analyst add an event, and refuses one without a title", async () => {
    stub(ANALYST);
    const { notify } = mount("/deformation/events?range=1y", <EventsPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Add event" }, { timeout: 5000 }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Add event" }));
    expect(await within(dialog).findByText("Give the event a title.")).toBeTruthy();
    fireEvent.change(within(dialog).getByLabelText("Title"), { target: { value: "Radome replaced" } });
    fireEvent.click(within(dialog).getByRole("button", { name: /^Stations/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: "ST02" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Add event" }));
    await waitFor(() => expect(notify).toHaveBeenCalledWith(expect.objectContaining({ type: "success" })));
    expect(await screen.findByText("Radome replaced")).toBeTruthy();
  });

  it("hides editing from a viewer", async () => {
    stub(VIEWER);
    mount("/deformation/events?range=3y", <EventsPage />);
    expect(await screen.findByText("Antenna replaced after lightning damage", {}, { timeout: 5000 })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add event" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Delete / })).toBeNull();
  });

  it("runs a model and protects the preferred run", async () => {
    stub(ANALYST);
    const { notify } = mount("/deformation/model", <SourcePage />);
    expect(await screen.findByText("Summit source, last 90 days", { selector: "h2" }, { timeout: 8000 })).toBeTruthy();
    const del = screen.getByRole("button", { name: /Delete/ });
    expect(del.getAttribute("aria-disabled") === "true" || del.hasAttribute("disabled")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Run model" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText(/^Title/), { target: { value: "Check run" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Run" }));
    await waitFor(() => expect(notify).toHaveBeenCalledWith(expect.objectContaining({ type: "success" })), { timeout: 8000 });
    expect(await screen.findByText("Check run", { selector: "h2" })).toBeTruthy();
  });

  it("checks an EDM measurement before recording it", async () => {
    stub(ANALYST);
    mount("/deformation/surveys", <SurveysPage />);
    fireEvent.click(await screen.findByRole("button", { name: "Record measurement" }, { timeout: 5000 }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Record" }));
    expect(await within(dialog).findByText("Enter the distance in metres.")).toBeTruthy();
    fireEvent.change(within(dialog).getByLabelText(/^Slope distance/), { target: { value: "10" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Record" }));
    expect(await within(dialog).findByText(/more than 0.5 m/)).toBeTruthy();
  });
});
