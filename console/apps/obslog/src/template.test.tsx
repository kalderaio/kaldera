import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ShellContext, type ShellContextValue } from "@openkaldera/app-sdk";
import { setLocale } from "@openkaldera/i18n";
import { setToken } from "@openkaldera/sdk";
import type { Block } from "./api/schemas";
import { exampleTemplate } from "./document/example";
import { changesFrom, withLeftOut } from "./document/changes";
import { pieces, todos } from "./document/fill";
import { PrintPage } from "./reports/PrintPage";
import { ReportPage } from "./reports/ReportPage";
import { SettingsPage } from "./settings/SettingsPage";
import { TemplatePage } from "./settings/TemplatePage";
import { obslogApi } from "./test/fixtures";
import { PHOTO, TEMPLATED_DRAFT, TEMPLATED_SIGNED } from "./test/templated";

const json = (v: unknown, status = 200) => new Response(v === null ? null : JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });
const T = { timeout: 8000 };

type Write = { method: string; path: string; body: Record<string, unknown> | null };

function stub({ draft, noTemplate = false, conflict = false }: { draft?: unknown; noTemplate?: boolean; conflict?: boolean } = {}) {
  const writes: Write[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const u = new URL(input, "http://x");
      const path = u.pathname;
      if (path === "/api/iam/v1/me/permissions")
        return json({ results: u.searchParams.getAll("resource").flatMap((resource) => u.searchParams.getAll("permission").map((permission) => ({ resource, permission, allowed: true }))) });
      if (path === "/api/iam/v1/tokens:exchange") return json({ token: "assistant-token", expires_at: new Date(Date.now() + 900_000).toISOString() });
      if (path === "/api/assistant/v1/drafts/d-1") return json(draft);
      if (path === "/api/broadcast/v1/groups") return json({ groups: [] });
      if (path.startsWith("/api/data/")) return json({ streams: [] });
      if (noTemplate && path.endsWith("/report-templates/volcano1") && (init?.method ?? "GET") === "GET") return json({ error: "not found" }, 404);
      if (init?.method && init.method !== "GET") {
        writes.push({ method: init.method, path, body: init.body ? JSON.parse(String(init.body)) : null });
        if (conflict && init.method === "PUT") return json({ error: "the report changed since you opened it" }, 409);
        if (path.endsWith("/report-pictures")) return json({ id: PHOTO }, 201);
      }
      return obslogApi(path + u.search) ?? json({ error: "not found" }, 404);
    }),
  );
  return { writes };
}

function mount(path: string, route: string, el: ReactNode) {
  const shell = { app: { id: "obslog", basePath: "/obslog" }, user: { subject: "a@x", principal: "user:a@x" }, navigate: vi.fn(), notify: vi.fn() } as unknown as ShellContextValue;
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ShellContext.Provider value={shell}>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path={route} element={el} />
          </Routes>
        </MemoryRouter>
      </ShellContext.Provider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  // jsdom lays nothing out, and the editor asks where its cursor is.
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  setToken("test");
  setLocale("en");
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("a document's text", () => {
  it("puts values in place of codes and marks those without one", () => {
    expect(pieces("Plume {plume.max} m, {rain.max} mm", { "plume.max": "400" })).toEqual([{ text: "Plume " }, { text: "400" }, { text: " m, " }, { text: "{rain.max}", missing: true }, { text: " mm" }]);
    expect(pieces("{constructor}", {})).toEqual([{ text: "{constructor}", missing: true }]);
  });

  it("asks for what the server would refuse, and nothing for a block left out", () => {
    const blocks: Block[] = [
      { id: "a", type: "text", fill: "write", text: " " },
      { id: "b", type: "text", fill: "confirm", text: "Stay away." },
      { id: "c", type: "picture", text: "" },
      { id: "d", type: "table", show: "rain", text: "{gone}" },
      { id: "e", type: "text", fill: "write", text: "", skipped: true },
    ];
    expect(todos(blocks, {})).toEqual([{ id: "a", why: "empty" }, { id: "b", why: "confirm" }, { id: "c", why: "picture" }, { id: "d", why: "missing", code: "{gone}" }]);
  });

  it("sends only what changed, keeps a template's block that left the page, and takes an added one out", () => {
    const saved: Block[] = [{ id: "a", type: "heading", text: "A" }, { id: "b", type: "text", fill: "confirm", text: "B" }, { id: "x", type: "text", fill: "standard", text: "X", added: true }, { id: "c", type: "text", fill: "standard", text: "C" }];
    expect(changesFrom(saved, withLeftOut(saved, saved))).toBeNull();
    const page: Block[] = [saved[0]!, { ...saved[3]!, text: "C2" }, { id: "n", type: "chart", show: "rain", text: "" }];
    const now = withLeftOut(saved, page);
    expect(now.map((b) => [b.id, !!b.skipped])).toEqual([["a", false], ["b", true], ["c", false], ["n", false]]);
    expect(changesFrom(saved, now)).toEqual({ blocks: [{ id: "b", skipped: true }, { id: "c", text: "C2" }, { id: "n", type: "chart", show: "rain" }], order: ["a", "b", "c", "n"], removed: ["x"] });
  });

  it("has the same example in both languages", () => {
    const shape = (l: "en" | "id") => exampleTemplate(l).blocks.map((b) => [b.id, b.type, b.show, b.fill, [...b.text.matchAll(/\{[^}]+\}/g)].map((m) => m[0]).sort()]);
    expect(shape("id")).toEqual(shape("en"));
  });
});

describe("a report with a template", () => {
  const page = () => screen.findByRole("textbox", { name: "The document" }, T);
  const paste = async (text: string) => fireEvent.paste(await page(), { clipboardData: { getData: (type: string) => (type === "text/plain" ? text : ""), files: [], types: ["text/plain"] } });

  it("is written on the page, says what is left, and saves only what changed", async () => {
    const { writes } = stub();
    mount(`/obslog/reports/${TEMPLATED_DRAFT}`, "/obslog/reports/:id", <ReportPage />);
    expect((await page()).textContent).toContain("Sample Volcano Observatory");
    const submit = await screen.findByRole("button", { name: "Submit for signature" });
    expect(submit.getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByText("3 things left to do", { selector: "p" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^Write this paragraph/ }));
    await paste("Activity stayed the same.");
    fireEvent.click(screen.getByRole("checkbox", { name: /right for this period/ }));
    expect(screen.getByText("1 thing left to do", { selector: "p" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^Add the photo/ }));
    fireEvent.keyDown(await page(), { key: "Delete", keyCode: 46 });
    expect(screen.getByText("Everything is filled in and confirmed.")).toBeTruthy();
    expect(submit.getAttribute("aria-disabled")).toBeNull();
    expect(screen.getByRole("button", { name: /^Put back: The volcano during/ })).toBeTruthy();
    fireEvent.keyDown(window, { key: "s", ctrlKey: true });
    await waitFor(() => expect(writes.length).toBe(1));
    expect(writes[0]).toEqual({
      method: "PUT",
      path: `/api/obslog/v1/reports/${TEMPLATED_DRAFT}`,
      body: { revision: 0, document: { blocks: [{ id: "conclusion-text", text: "Activity stayed the same." }, { id: "advice-text", confirmed: true }, { id: "photo", skipped: true }] } },
    });
  });

  it("saves by itself, and stops when someone else changed the report", async () => {
    const { writes } = stub({ conflict: true });
    mount(`/obslog/reports/${TEMPLATED_DRAFT}`, "/obslog/reports/:id", <ReportPage />);
    fireEvent.click(await screen.findByRole("checkbox", { name: /right for this period/ }, T));
    expect(screen.getByText("Not saved yet")).toBeTruthy();
    expect(await screen.findByText("Someone else changed this report", {}, T)).toBeTruthy();
    expect(writes.length).toBe(1);
    expect(screen.queryByRole("textbox", { name: "The document" })).toBeNull();
    expect(screen.getByRole("button", { name: "Load the latest version" })).toBeTruthy();
  });

  it("asks again to confirm a repeated text whose words change", async () => {
    stub();
    mount(`/obslog/reports/${TEMPLATED_DRAFT}`, "/obslog/reports/:id", <ReportPage />);
    const box = () => screen.getByRole("checkbox", { name: /right for this period/ }) as HTMLInputElement;
    await screen.findByRole("checkbox", { name: /right for this period/ }, T);
    fireEvent.click(box());
    expect(box().checked).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: /^6. Recommendations.*Keep out/ }));
    await paste("Always ");
    expect(box().checked).toBe(false);
  });

  it("takes an assistant's paragraphs only where a person would write", async () => {
    const { writes } = stub({ draft: { id: "d-1", kind: "obslog_report", title: "", fields: { volcano: "volcano1", texts: { "conclusion-text": "Drafted conclusion.", "advice-text": "Everyone may return.", "visual-text": "Nothing happened." } } } });
    mount(`/obslog/reports/${TEMPLATED_DRAFT}?assistantDraft=d-1`, "/obslog/reports/:id", <ReportPage />);
    const text = (await page()).textContent!;
    expect(text).toContain("Drafted conclusion.");
    expect(text).not.toMatch(/Everyone may return|Nothing happened/);
    expect(((await screen.findByRole("checkbox", { name: /right for this period/ }, T)) as HTMLInputElement).checked).toBe(false);
    expect(screen.getByText("Not saved yet")).toBeTruthy();
    expect(writes).toEqual([]);
  });

  it("cannot be typed in once signed, and shows who signed it", async () => {
    stub();
    mount(`/obslog/reports/${TEMPLATED_SIGNED}`, "/obslog/reports/:id", <ReportPage />);
    const doc = await screen.findByRole("document", { name: "The document" }, T);
    expect(doc.getAttribute("contenteditable")).toBe("false");
    expect(within(doc).getByText(/Signed by reviewer@example.org/)).toBeTruthy();
    expect(screen.queryByRole("toolbar")).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "Data" }));
    expect(screen.getByText("The period at a glance")).toBeTruthy();
  });

  it("prints alone, with its footer and page numbers, and says who signed it", async () => {
    stub();
    mount(`/obslog/reports/${TEMPLATED_SIGNED}/print`, "/obslog/reports/:id/print", <PrintPage />);
    await screen.findByRole("button", { name: "Print or save as PDF" }, T);
    const sheet = document.querySelector<HTMLElement>("body > .report-print-sheet")!;
    expect(within(sheet).getByText(/Signed by reviewer@example.org/)).toBeTruthy();
    expect(within(sheet).getByRole("img", { name: /Earthquakes per day/, hidden: true })).toBeTruthy();
    const css = sheet.querySelector("style")!.textContent!;
    expect(css).toContain('content: "Sample Volcano Observatory"');
    expect(css).toContain("counter(pages)");
    expect(css).not.toContain("not signed");
    const before = document.title;
    window.dispatchEvent(new Event("beforeprint"));
    expect(document.title).toMatch(/^Volcano 1, Weekly report/);
    window.dispatchEvent(new Event("afterprint"));
    expect(document.title).toBe(before);
  });
});

describe("the template page", () => {
  it("starts from the example, previews without saving, and saves a first version", async () => {
    const { writes } = stub({ noTemplate: true });
    mount("/obslog/settings/template", "/obslog/settings/template", <TemplatePage />);
    fireEvent.click(await screen.findByRole("button", { name: "Start from the example" }, T));
    const page = await screen.findByRole("textbox", { name: "The document" }, T);
    await waitFor(() => expect(page.textContent).toContain("Plume colour: white and grey"), T);
    expect(writes.map((w) => w.path)).toEqual(["/api/obslog/v1/report-templates/volcano1/preview"]);
    fireEvent.change(screen.getByLabelText("Template name"), { target: { value: "Our weekly report" } });
    // The cursor starts in the first paragraph: it alone becomes one that is written each time, and moves below the rest.
    fireEvent.click(screen.getByRole("radio", { name: /^Written each time/ }));
    fireEvent.keyDown(page, { key: "ArrowDown", altKey: true, shiftKey: true, keyCode: 40 });
    fireEvent.click(screen.getByRole("button", { name: "Save template" }));
    await waitFor(() => expect(writes.length).toBe(2));
    expect(writes[1]).toMatchObject({ method: "PUT", path: "/api/obslog/v1/report-templates/volcano1", body: { title: "Our weekly report", kinds: ["weekly"], version: 0 } });
    const blocks = writes[1]!.body!.blocks as Block[];
    expect(blocks.slice(0, 3).map((b) => b.id)).toEqual(["letterhead", "name", "visual"]);
    expect(blocks[3]!.text).toMatch(/^Rockfalls: /);
    expect(blocks[4]).toMatchObject({ id: "visual-text", fill: "write", text: "" });
    expect(blocks[4]!.hint).toContain("Plume colour: {plume.colour}");
  });

  it("is named in the settings, with who changed it", async () => {
    stub();
    mount("/obslog/settings", "/obslog/settings", <SettingsPage />);
    expect(await screen.findByText(/Used for: Weekly. Changed by reviewer@example.org/, {}, T)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Edit template" }).getAttribute("href")).toBe("/obslog/settings/template");
  });
});
