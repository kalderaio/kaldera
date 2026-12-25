import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ShellContext, type ShellContextValue } from "@openkaldera/app-sdk";
import { setLocale } from "@openkaldera/i18n";
import { setToken } from "@openkaldera/sdk";
import demo from "../../../../src/test/fixtures/demo.json";
import { emptyFields } from "../model/vona";
import { aviationApi } from "../test/fixtures";
import { ComposePage } from "./ComposePage";
import { fromDraft } from "./draft";

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });
const ANALYST = ["aviation.notices.list", "aviation.observations.list", "registry.network.read", "aviation.notices.create", "aviation.settings.read"];

const FIELDS = { volcano: "volcano1", activity: "eruption_ongoing", cloud_kind: "height", cloud_height_m: 5000, remarks: "ASH EMISSION OBSERVED", svo: 42, audience: ["x"] };

function stub(draft: unknown, status = 200) {
  const writes: { method: string; path: string; body: unknown }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const u = new URL(input, "http://x");
      if (u.pathname === "/api/iam/v1/me/permissions")
        return json({ results: u.searchParams.getAll("resource").flatMap((resource) => u.searchParams.getAll("permission").map((permission) => ({ resource, permission, allowed: ANALYST.includes(permission) }))) });
      if (u.pathname === "/api/iam/v1/tokens:exchange") return json({ token: "assistant-token", expires_at: new Date(Date.now() + 900_000).toISOString() });
      if (init?.method && init.method !== "GET") {
        writes.push({ method: init.method, path: u.pathname, body: init.body ? JSON.parse(String(init.body)) : null });
        return json({ error: "not in this test" }, 409);
      }
      if (u.pathname === "/api/assistant/v1/drafts/d-1") return json(draft, status);
      if (u.pathname === "/api/registry/v1/network") return json((demo as Record<string, unknown>)["/api/registry/v1/network"]);
      return aviationApi(u.pathname + u.search) ?? json({ error: "not found" }, 404);
    }),
  );
  return { writes };
}

function mount(path: string) {
  const shell = { app: { id: "aviation", basePath: "/aviation" }, user: { subject: "a@x", principal: "user:a@x" }, navigate: vi.fn(), notify: vi.fn() } as unknown as ShellContextValue;
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ShellContext.Provider value={shell}>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="/aviation/compose" element={<ComposePage />} />
          </Routes>
        </MemoryRouter>
      </ShellContext.Provider>
    </QueryClientProvider>,
  );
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

describe("fromDraft", () => {
  it("copies known elements of the right type and ignores the rest", () => {
    const base = { ...emptyFields("volcano1"), svo: "VOLCANO1 OBS" };
    const out = fromDraft({ ...FIELDS, current_code: "purple", lat: "x", lon: null, cloud_above: true, observation_ids: ["o-1", 3] }, base);
    expect(out.fields).toMatchObject({ activity: "eruption_ongoing", cloud_kind: "height", cloud_height_m: 5000, remarks: "ASH EMISSION OBSERVED", svo: "VOLCANO1 OBS", current_code: "green", lat: null, lon: null, cloud_above: true });
    expect(out.fields).not.toHaveProperty("audience");
    expect(out.observation_ids).toEqual(["o-1"]);
  });
});

describe("compose from an assistant draft", () => {
  it("fills the form and says so, and saves only when the person saves", async () => {
    const { writes } = stub({ id: "d-1", kind: "vona", title: "Volcano 1 ash", fields: FIELDS });
    mount("/aviation/compose?assistantDraft=d-1");
    expect(await screen.findByText("Filled in from the assistant's draft “Volcano 1 ash”", {}, { timeout: 8000 })).toBeTruthy();
    expect((screen.getByLabelText("Height in metres") as HTMLInputElement).value).toBe("5000");
    expect(screen.getByDisplayValue("ASH EMISSION OBSERVED")).toBeTruthy();
    await new Promise((r) => setTimeout(r, 50));
    expect(writes).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: /Save draft/ }));
    await waitFor(() => expect(writes.length).toBe(1));
    expect(writes[0]).toMatchObject({ method: "POST", path: "/api/aviation/v1/notices", body: { remarks: "ASH EMISSION OBSERVED", cloud_height_m: 5000 } });
    expect(writes[0]!.body).not.toHaveProperty("audience");
  });

  it("keeps the normal form and warns when the draft is for another form or cannot be read", async () => {
    const { writes } = stub({ id: "d-1", kind: "broadcast", title: "", fields: FIELDS });
    mount("/aviation/compose?assistantDraft=d-1");
    expect(await screen.findByText("That assistant draft is not for this form", {}, { timeout: 8000 })).toBeTruthy();
    expect(screen.queryByDisplayValue("ASH EMISSION OBSERVED")).toBeNull();
    cleanup();
    stub({ error: "gone" }, 404);
    mount("/aviation/compose?assistantDraft=d-1");
    expect(await screen.findByText("The assistant's draft could not be loaded", {}, { timeout: 8000 })).toBeTruthy();
    expect(screen.queryByDisplayValue("ASH EMISSION OBSERVED")).toBeNull();
    expect(writes).toEqual([]);
  });
});
