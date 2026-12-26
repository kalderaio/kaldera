import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ShellContext, type ShellContextValue } from "@openkaldera/app-sdk";
import { setLocale } from "@openkaldera/i18n";
import type { HazardMap } from "@openkaldera/registry";
import { setToken } from "@openkaldera/sdk";
import { HazardCard } from "./HazardCard";

const ring = (r: number) => [[2 - r, 1 - r], [2 + r, 1 - r], [2 + r, 1 + r], [2 - r, 1 + r], [2 - r, 1 - r]];
const geojson = (at = 0) =>
  JSON.stringify({ type: "FeatureCollection", features: ["II", "III"].map((z, i) => ({ type: "Feature", properties: { ZONE: z }, geometry: { type: "Polygon", coordinates: [ring(0.2 - i / 10).map(([x, y]) => [x! + at, y])] } })) });
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });
let puts: { version: number; doc: HazardMap }[];

beforeEach(() => {
  setToken("test");
  setLocale("en");
  puts = [];
  vi.stubGlobal("fetch", vi.fn(async (_: string, init?: RequestInit) => {
    if (init?.method !== "PUT") return json({ error: "none" }, 404);
    puts.push(JSON.parse(String(init.body)));
    return json({ scope: "v1", version: 1, updated_by: "r@x", updated_at: "2026-12-02T00:00:00Z", note: "", doc: puts[0]!.doc });
  }));
});
afterEach(() => (cleanup(), vi.unstubAllGlobals()));

function Host({ can }: { can: boolean }) {
  const [draft, setDraft] = useState<HazardMap | undefined>();
  return <HazardCard volcano="v1" name="Volcano One" summit={{ lat: 1, lon: 2 }} can={can} reason="Reviewers only" draft={draft} onDraft={setDraft} />;
}
async function mount(can = true) {
  const shell = { app: null, user: { subject: "r@x", principal: "user:r@x" }, navigate: vi.fn(), notify: vi.fn() } as unknown as ShellContextValue;
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><ShellContext.Provider value={shell}><Host can={can} /></ShellContext.Provider></QueryClientProvider>);
  return (await screen.findByLabelText("Zone file (GeoJSON)")) as HTMLInputElement;
}
const choose = (input: HTMLInputElement, text: string) => fireEvent.change(input, { target: { files: [new File([text], "zones.geojson")] } });

describe("hazard zone settings", () => {
  it("publishes a file's zones once the map says who issued it and when", async () => {
    choose(await mount(), geojson());
    const list = within(await screen.findByRole("list"));
    expect(list.getAllByRole("textbox", { name: /^Name of zone/ }).map((i) => (i as HTMLInputElement).value)).toEqual(["III", "II"]);
    expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).getAttribute("aria-disabled") ?? String((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled)).toBe("true");
    fireEvent.change(screen.getByLabelText("Map name"), { target: { value: "Zones 2026" } });
    fireEvent.change(screen.getByLabelText("Issued by"), { target: { value: "Survey" } });
    fireEvent.change(screen.getByLabelText("Issue date"), { target: { value: "2026-01-15" } });
    fireEvent.click(list.getByRole("button", { name: "Move II up" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(puts).toHaveLength(1));
    expect(puts[0]).toMatchObject({ version: 0, doc: { title: "Zones 2026", source: "Survey", issued: "2026-01-15", zones: [{ name: "II" }, { name: "III" }] } });
  });

  it("explains a file it cannot use, and warns about zones far from the summit", async () => {
    const input = await mount();
    choose(input, "PK");
    expect(await screen.findByText(/export it as GeoJSON/)).toBeTruthy();
    choose(input, geojson(5));
    expect(await screen.findByText(/km from the summit/)).toBeTruthy();
    expect(screen.queryByText(/export it as GeoJSON/)).toBeNull();
  });

  it("is read-only without the permission", async () => {
    expect((await mount(false)).disabled).toBe(true);
  });
});
