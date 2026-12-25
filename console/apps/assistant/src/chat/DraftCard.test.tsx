import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { setLocale } from "@openkaldera/i18n";
import { ShellContext, type ShellContextValue } from "@openkaldera/app-sdk";
import { forgetAppTokens, setToken } from "@openkaldera/sdk";
import type { DraftBlock } from "../contract_gen";
import axe from "axe-core";
import { DraftCard } from "./DraftCard";

type Call = { url: string; method: string };
let calls: Call[] = [];
let saveAnswer: () => Response;

const vona = {
  id: "d-1",
  kind: "vona",
  op: "aviation.createNotice",
  title: "VONA for the morning",
  fields: { volcano: "v1", current_code: "orange", remarks: "Ash seen above the summit", cloud_above: true },
  conversation: "cv-1",
  turn: "t-1",
  open: "/aviation/compose?assistantDraft=d-1",
  saved_as: null,
  saved_href: null,
  saved_at: null,
  created_at: "2026-12-20T01:00:00Z",
};

const block = (over: Partial<DraftBlock> = {}): DraftBlock => ({
  kind: "draft",
  id: "d-1",
  draft: "d-1",
  draft_kind: "vona",
  title: "VONA for the morning",
  open: "/aviation/compose?assistantDraft=d-1",
  ...over,
});

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });

beforeEach(() => {
  calls = [];
  saveAnswer = () => json({ ...vona, saved_as: "n-1", saved_href: "/aviation/compose/n-1", saved_at: "2026-12-20T02:00:00Z" });
  setToken("test-token");
  forgetAppTokens();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = (init.method ?? "GET").toUpperCase();
      calls.push({ url, method });
      if (url.endsWith("/drafts/d-1/save")) return saveAnswer();
      if (url.endsWith("/drafts/d-1")) return json(vona);
      if (url.endsWith("/drafts/d-2")) return json({ ...vona, id: "d-2", kind: "obslog_entry", op: null, fields: { weather: "rain", sounds: ["rumble"] }, open: "/obslog/log/new?assistantDraft=d-2" });
      return json({ error: "not found" }, 404);
    }),
  );
});

afterEach(() => {
  cleanup();
  setLocale("en");
  vi.unstubAllGlobals();
});

const shell = {
  catalog: { apps: [{ id: "aviation", name: "Aviation", basePath: "/aviation" }, { id: "obslog", name: "Observation log", basePath: "/obslog" }], external: [] },
} as unknown as ShellContextValue;

function mount(b: DraftBlock) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <ShellContext.Provider value={shell}>
        <MemoryRouter>
          <DraftCard block={b} conversation="cv-1" />
        </MemoryRouter>
      </ShellContext.Provider>
    </QueryClientProvider>,
  );
}

describe("draft card", () => {
  it("shows the draft in full, and opens it in its app without saving", async () => {
    mount(block());
    const card = screen.getByRole("region", { name: /VONA for the morning/ });
    await within(card).findByText("Ash seen above the summit");
    expect(within(card).getByText("Colour code")).toBeTruthy();
    expect(within(card).getByText("orange")).toBeTruthy();
    expect(within(card).getByText("Yes")).toBeTruthy();
    const open = within(card).getByRole("link", { name: "Open in Aviation" });
    expect(open.getAttribute("href")).toBe("/aviation/compose?assistantDraft=d-1");
    fireEvent.click(open);
    expect(calls.filter((c) => c.method !== "GET")).toEqual([]);
  });

  it("saves only after the person confirms, then links to the saved draft", async () => {
    mount(block());
    const save = await screen.findByRole("button", { name: "Save as draft" });
    fireEvent.click(save);
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain("Nothing is sent, submitted or published");
    expect(calls.filter((c) => c.method === "POST")).toEqual([]);
    fireEvent.click(within(dialog).getByRole("button", { name: "Save as draft" }));
    const link = await screen.findByRole("link", { name: "Open the saved draft" });
    expect(link.getAttribute("href")).toBe("/aviation/compose/n-1");
    expect(calls.filter((c) => c.method === "POST").map((c) => c.url)).toEqual(["/api/assistant/v1/conversations/cv-1/drafts/d-1/save"]);
    expect(screen.queryByRole("button", { name: "Save as draft" })).toBeNull();
  });

  it("tells the person when the app refuses the draft", async () => {
    saveAnswer = () => json({ error: "volcano is required", code: "draft_refused" }, 422);
    mount(block());
    fireEvent.click(await screen.findByRole("button", { name: "Save as draft" }));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Save as draft" }));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Aviation refused the draft: volcano is required");
    expect(screen.getByRole("button", { name: "Save as draft" })).toBeTruthy();
  });

  it("offers no save for a log entry, only the app", async () => {
    mount(block({ id: "d-2", draft: "d-2", draft_kind: "obslog_entry", title: "Night entry", open: "/obslog/log/new?assistantDraft=d-2" }));
    await screen.findByText("rumble");
    expect(screen.getByText(/Log entries are written in the app/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open in Observation log" })).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("button", { name: "Save as draft" })).toBeNull());
  });

  it("passes axe with the draft shown and saved", async () => {
    const { container } = mount(block());
    fireEvent.click(await screen.findByRole("button", { name: "Save as draft" }));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Save as draft" }));
    await screen.findByRole("link", { name: "Open the saved draft" });
    const results = await axe.run(container, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"] },
      rules: { "color-contrast": { enabled: false }, region: { enabled: false }, "page-has-heading-one": { enabled: false } },
    });
    expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`)).toEqual([]);
  });

  it("reads in Indonesian", async () => {
    setLocale("id");
    mount(block());
    expect(await screen.findByRole("button", { name: "Simpan sebagai draf" })).toBeTruthy();
    expect(screen.getByText("Kode warna")).toBeTruthy();
  });
});
