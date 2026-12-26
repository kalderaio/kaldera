import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { setZoneChoice, setZoneContext } from "@openkaldera/i18n";
import { ReadingDialog } from "./ReadingDialog";

const sent: Record<string, unknown>[] = [];
beforeEach(() => {
  sent.length = 0;
  vi.stubGlobal("fetch", vi.fn(async (_: string, init?: RequestInit) => {
    if (init?.body) sent.push(JSON.parse(String(init.body)));
    return new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } });
  }));
});
afterEach(() => {
  cleanup();
  setZoneChoice("volcano");
  setZoneContext({ volcano: null });
  vi.unstubAllGlobals();
});

it("reads a typed time in the zone the field names, even when the zone changes meanwhile", async () => {
  setZoneContext({ volcano: "Asia/Kolkata" });
  render(<QueryClientProvider client={new QueryClient()}><ReadingDialog open onClose={() => {}} siteId="s1" /></QueryClientProvider>);
  const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
  type("Parameter", "so2");
  type("Value", "12");
  type(/^Unit/, "t/d");
  type("Observed at (UTC+05:30)", "2026-06-01T02:00");
  act(() => setZoneChoice("utc"));
  expect(screen.getByLabelText<HTMLInputElement>("Observed at (UTC+05:30)").value).toBe("2026-06-01T02:00");
  fireEvent.click(screen.getByRole("button", { name: "Record reading" }));
  await waitFor(() => expect(sent[0]).toMatchObject({ observed_at: "2026-05-31T20:30:00.000Z" }));
});
