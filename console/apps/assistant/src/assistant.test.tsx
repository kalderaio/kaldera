import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { setLocale } from "@openkaldera/i18n";
import { ShellContext, useAssistantContext, useAssistantSnapshot, type AssistantPageContext, type ShellContextValue } from "@openkaldera/app-sdk";
import { ApiError, forgetAppTokens, setToken } from "@openkaldera/sdk";
import { ConversationsPage } from "./ConversationsPage";
import { SettingsPage } from "./SettingsPage";
import { UsagePage } from "./UsagePage";
import { AssistantPanel, setPanelConversation } from "./Panel";
import { BLOCK_KINDS, DRAFT_KINDS } from "./contract_gen";
import { forget, problemKind } from "./live";
import { app } from "./index";
import { assistantApi, OVERNIGHT, sse, STATUS } from "./test/fixtures";

type Call = { url: string; method: string; body: unknown; headers: Headers };
let calls: Call[] = [];
let override: ((url: string, method: string) => Response | Promise<Response> | null) | null = null;

beforeEach(() => {
  calls = [];
  override = null;
  setToken("test-token");
  forgetAppTokens();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.pathname + input.search : input.url;
      const method = (init.method ?? "GET").toUpperCase();
      calls.push({ url, method, body: init.body ? JSON.parse(String(init.body)) : undefined, headers: new Headers(init.headers) });
      const o = override?.(url, method);
      if (o) return o;
      if (url.startsWith("/api/iam/v1/me/permissions")) {
        const q = new URLSearchParams(url.split("?")[1]);
        return new Response(JSON.stringify({ results: q.getAll("permission").map((permission) => ({ resource: q.get("resource"), permission, allowed: true })) }), { status: 200 });
      }
      if (method !== "GET" && !url.startsWith("/api/iam/")) return new Response(null, { status: 204 });
      return assistantApi(url) ?? new Response(JSON.stringify({ error: "not found" }), { status: 404 });
    }),
  );
});

afterEach(() => {
  cleanup();
  setLocale("en");
  setPanelConversation(null);
  for (const id of ["cv-new", "cv-overnight"]) forget(id);
  vi.unstubAllGlobals();
});

const shell = { app: { id: "assistant", basePath: "/assistant" }, user: { subject: "a@x", principal: "user:a@x" }, navigate: vi.fn(), notify: vi.fn() } as unknown as ShellContextValue;

function mount(el: React.ReactNode, path = "/", route = "*") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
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

function Publisher({ ctx }: { ctx: AssistantPageContext }) {
  useAssistantContext(ctx);
  return null;
}

const PICKER_CTX: AssistantPageContext = {
  volcano: "volcano1",
  catalogue: "main",
  event: "ev-0214",
  selection: { start: "2026-12-20T02:13:00.000Z", end: "2026-12-20T02:16:00.000Z" },
  channels: ["FDSN:XX_ST01_00_H_H_Z", "FDSN:XX_ST01_00_H_H_N", "FDSN:XX_ST01_00_H_H_E"],
  filter: { kind: "bandpass", low_hz: 1, high_hz: 10 },
  view: { spectrogram: true },
  display: { volcano: "Volcano 1", event: "02:14:07" },
};

const page = { app: "picker", appName: "Picker", route: "/picker" };

async function ask(text: string) {
  const box = await screen.findByRole("textbox", { name: "Question" });
  fireEvent.change(box, { target: { value: text } });
  fireEvent.keyDown(box, { key: "Enter" });
}

describe("assistant panel", () => {
  it("streams an answer: tool progress, text by paragraph, blocks, then sources from the stored turn", async () => {
    let finish!: () => void;
    const gate = new Promise<void>((r) => (finish = r));
    let stored = false;
    override = (url, method) => {
      if (url === "/api/assistant/v1/conversations" && method === "POST") return new Response(JSON.stringify({ ...OVERNIGHT, id: "cv-new", turns: undefined }), { status: 201 });
      if (url === "/api/assistant/v1/conversations/cv-new" && method === "GET") return new Response(JSON.stringify(stored ? { ...OVERNIGHT, id: "cv-new" } : { ...OVERNIGHT, id: "cv-new", turns: [] }), { status: 200 });
      if (url === "/api/assistant/v1/conversations/cv-new/turns") {
        const enc = new TextEncoder();
        const ev = (name: string, data: object) => enc.encode(`event: ${name}\ndata: ${JSON.stringify({ type: name, ...data })}\n\n`);
        const body = new ReadableStream<Uint8Array>({
          async start(c) {
            c.enqueue(ev("turn.started", { turn: "tn-1" }));
            c.enqueue(ev("tool.started", { call: "t1", tool: "fdsnws_get_series", label: "Reading RSAM" }));
            await gate;
            c.enqueue(ev("tool.finished", { call: "t1", ok: true, ms: 420 }));
            c.enqueue(ev("text.delta", { text: "RSAM at two summit stations rose about 40% after 01:30 [c1]" }));
            c.enqueue(ev("text.delta", { text: ", with 23 events, mostly MP [c2].\n\nNo alarms" }));
            c.enqueue(ev("text.delta", { text: " opened." }));
            c.enqueue(ev("block", { block: OVERNIGHT.turns[0]!.blocks[1] }));
            c.enqueue(ev("usage", { input: 1000, output: 200, cache_read: 0, cache_write: 0, cost: 0.01 }));
            stored = true;
            c.enqueue(ev("turn.finished", { stop: "end_turn" }));
            c.close();
          },
        });
        return new Response(body, { status: 200, headers: { "Content-Type": "text/event-stream" } });
      }
      return null;
    };
    mount(
      <>
        <Publisher ctx={PICKER_CTX} />
        <AssistantPanel page={page} placement="drawer" onClose={() => {}} />
      </>,
    );
    expect(await screen.findByText("Picker · Volcano 1 · event 02:14:07 · 3 ch · 1–10 Hz")).toBeTruthy();
    await ask("What happened overnight?");
    expect(await screen.findByText("Reading RSAM…")).toBeTruthy();
    const post = calls.find((c) => c.url.endsWith("/turns"))!;
    expect(post.headers.get("Authorization")).toBe("Bearer assistant-app-token");
    expect(calls.find((c) => c.url === "/api/iam/v1/tokens:exchange")!.body).toEqual({ audience: "assistant", ttl_seconds: 900 });
    expect(calls.filter((c) => c.url.startsWith("/api/assistant/")).every((c) => c.headers.get("Authorization") === "Bearer assistant-app-token")).toBe(true);
    expect(post.headers.get("Accept")).toBe("text/event-stream");
    expect(post.body).toEqual({
      text: "What happened overnight?",
      context: { app: "picker", route: "/picker", volcano: "volcano1", catalogue: "main", event: "ev-0214", selection: PICKER_CTX.selection, channels: PICKER_CTX.channels, filter: PICKER_CTX.filter, view: PICKER_CTX.view },
    });
    expect(calls.find((c) => c.url === "/api/assistant/v1/conversations" && c.method === "POST")!.body).toEqual({ title: "What happened overnight?", app: "picker" });
    await act(async () => finish());
    // The stored turn brings the citations: handles become links to console routes.
    const [link, evidenceLink] = await screen.findAllByRole("link", { name: "Source 1: RSAM window" });
    expect(link!.getAttribute("href")).toBe("/rsam?station=ST01");
    expect(evidenceLink!.getAttribute("href")).toBe("/rsam?station=ST01");
    expect(screen.getByRole("navigation", { name: "Sources" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "Table: Events by type" })).toBeTruthy();
    const card = screen.getByRole("region", { name: "Suggested type" });
    expect(within(card).getByText("Shallow volcano-tectonic")).toBeTruthy();
    expect(within(card).getByText("Confidence medium")).toBeTruthy();
    expect(within(card).getByRole("link", { name: "Use Shallow volcano-tectonic in the picker" }).getAttribute("href")).toBe("/picker?volcano=volcano1&event=ev-0214&type=VTB");
    expect(within(card).getByRole("link", { name: "Use MP in the picker" }).getAttribute("href")).toBe("/picker?volcano=volcano1&event=ev-0214&type=MP");
    expect(within(card).getByRole("link", { name: "Open in picker" }).getAttribute("href")).toBe("/picker?volcano=volcano1&event=ev-0214");
    expect(within(card).getByRole("list", { name: "Caveats" })).toBeTruthy();
    expect(screen.getByText("Read 1 source")).toBeTruthy();
    await waitFor(() => expect(document.querySelector("[aria-live='polite']")!.textContent).toContain("Answer finished."));
    expect(screen.getByRole("button", { name: "Good answer" })).toBeTruthy();
  });

  it("announces each finished paragraph, not each token", async () => {
    const { finishedParagraphs } = await import("./chat/Chat");
    expect(finishedParagraphs("First one [c1].\n\nSecond, still stream", true)).toEqual(["First one ."]);
    expect(finishedParagraphs("First one.\n\nSecond.", false)).toEqual(["First one.", "Second."]);
  });

  it("includes the page's view only when asked, allowed and offered, and asks for deep analysis", async () => {
    const png = new Blob([new Uint8Array([137, 80, 78, 71])], { type: "image/png" });
    const take = async () => png;
    function Snap() {
      useAssistantSnapshot(take);
      return null;
    }
    override = (url) => {
      if (url === "/api/assistant/v1/status") return new Response(JSON.stringify({ ...STATUS, images: true }), { status: 200 });
      if (url.endsWith("/conversations/cv-overnight/turns")) return sse([["turn.started", { turn: "tn-5" }], ["text.delta", { text: "Fine." }], ["turn.finished", { stop: "end_turn" }]]);
      return null;
    };
    setPanelConversation("cv-overnight");
    mount(
      <>
        <Publisher ctx={PICKER_CTX} />
        <Snap />
        <AssistantPanel page={page} placement="docked" onClose={() => {}} />
      </>,
    );
    fireEvent.click(await screen.findByRole("checkbox", { name: "Include view" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Think harder" }));
    await ask("What type is this?");
    await waitFor(() => expect(calls.some((c) => c.url.endsWith("/turns"))).toBe(true));
    const body = calls.find((c) => c.url.endsWith("/turns"))!.body as { images: { media_type: string; data: string }[]; deep: boolean };
    expect(body.images).toEqual([{ media_type: "image/png", data: "iVBORw==" }]);
    expect(body.deep).toBe(true);
    expect((screen.getByRole("checkbox", { name: "Include view" }) as HTMLInputElement).checked).toBe(false);
  });

  it("offers no view when the site does not allow images", async () => {
    function Snap() {
      useAssistantSnapshot(async () => null);
      return null;
    }
    setPanelConversation("cv-overnight");
    mount(
      <>
        <Publisher ctx={PICKER_CTX} />
        <Snap />
        <AssistantPanel page={page} placement="docked" onClose={() => {}} />
      </>,
    );
    expect(await screen.findByRole("checkbox", { name: "Think harder" })).toBeTruthy();
    expect(screen.queryByRole("checkbox", { name: "Include view" })).toBeNull();
  });

  it("sends no context once the chip is removed", async () => {
    override = (url) => (url.endsWith("/conversations/cv-overnight/turns") ? sse([["turn.started", { turn: "tn-2" }], ["text.delta", { text: "Fine." }], ["turn.finished", { stop: "end_turn" }]]) : null);
    setPanelConversation("cv-overnight");
    mount(
      <>
        <Publisher ctx={PICKER_CTX} />
        <AssistantPanel page={page} placement="docked" onClose={() => {}} />
      </>,
    );
    fireEvent.click(await screen.findByRole("button", { name: "Leave the page's context out" }));
    expect(screen.getByText("The page's context is left out.")).toBeTruthy();
    await ask("And now?");
    await waitFor(() => expect(calls.some((c) => c.url.endsWith("/turns"))).toBe(true));
    expect(calls.find((c) => c.url.endsWith("/turns"))!.body).toEqual({ text: "And now?" });
  });

  it("stops a running answer: posts cancel for the turn and shows it stopped", async () => {
    override = (url) => {
      if (url.endsWith("/conversations/cv-overnight/turns")) {
        const enc = new TextEncoder();
        const body = new ReadableStream<Uint8Array>({
          start(c) {
            c.enqueue(enc.encode(`event: turn.started\ndata: {"type":"turn.started","turn":"tn-9"}\n\nevent: text.delta\ndata: {"type":"text.delta","text":"Looking"}\n\n`));
          },
        });
        return new Response(body, { status: 200 });
      }
      return null;
    };
    setPanelConversation("cv-overnight");
    mount(<AssistantPanel page={page} placement="drawer" onClose={() => {}} />);
    await ask("Long question");
    fireEvent.click(await screen.findByRole("button", { name: "Stop" }));
    await screen.findByText("Stopped.");
    expect(calls.some((c) => c.url === "/api/assistant/v1/conversations/cv-overnight/turns/tn-9/cancel" && c.method === "POST")).toBe(true);
  });

  it("shows the refusals: allowance used up, and a stream error", async () => {
    override = (url) =>
      url.endsWith("/conversations/cv-overnight/turns") ? new Response(JSON.stringify({ error: "daily allowance reached", code: "allowance_reached" }), { status: 429, headers: { "Retry-After": "3600" } }) : null;
    setPanelConversation("cv-overnight");
    mount(<AssistantPanel page={page} placement="drawer" onClose={() => {}} />);
    await ask("Again?");
    expect(await screen.findByText("You have used today's allowance. Ask again tomorrow.")).toBeTruthy();
    cleanup();
    forget("cv-overnight");

    override = (url) => (url.endsWith("/turns") ? sse([["turn.started", { turn: "tn-3" }], ["error", { code: "provider", message: "The provider refused." }], ["turn.finished", { stop: "error" }]]) : null);
    mount(<AssistantPanel page={page} placement="drawer" onClose={() => {}} />);
    await ask("Again?");
    expect(await screen.findByText("The provider refused.")).toBeTruthy();
  });

  it("names the service's refusals by their code", () => {
    expect(problemKind(new ApiError(429, "", "site_capped"))).toBe("siteCapped");
    expect(problemKind(new ApiError(409, "", "turn_running"))).toBe("running");
    expect(problemKind(new ApiError(503, "", "iam_unavailable"))).toBe("iam");
    expect(problemKind(new ApiError(503, "", "assistant_off"))).toBe("off");
    expect(problemKind(new ApiError(403, "", "assistant_token_required"))).toBe("forbidden");
    expect(problemKind(new ApiError(403, "", "app_refused"))).toBe("forbidden");
    expect(problemKind(new ApiError(501, "", "not_implemented"))).toBe("notImplemented");
  });

  it("shows test mode and why an answer stopped short", async () => {
    override = (url) => {
      if (url.endsWith("/status")) return new Response(JSON.stringify({ ...STATUS, mode: "replay" }), { status: 200 });
      if (url.endsWith("/turns")) return sse([["turn.started", { turn: "tn-4" }], ["text.delta", { text: "Partial" }], ["turn.finished", { stop: "cap_time" }]]);
      return null;
    };
    setPanelConversation("cv-overnight");
    mount(<AssistantPanel page={page} placement="drawer" onClose={() => {}} />);
    expect(await screen.findByText("Test mode: recorded answers")).toBeTruthy();
    await ask("Slow?");
    expect(await screen.findByText("The answer reached its time limit and may be incomplete.")).toBeTruthy();
  });

  it("says when the assistant is off and links owners to its settings", async () => {
    override = (url) => (url.endsWith("/status") ? new Response(JSON.stringify({ ...STATUS, mode: "off" }), { status: 200 }) : null);
    mount(<AssistantPanel page={null} placement="drawer" onClose={() => {}} />);
    expect(await screen.findByRole("heading", { name: "The assistant is off" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Assistant settings" }).getAttribute("href")).toBe("/assistant/settings");
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("never links a citation outside the console", async () => {
    const { consoleRoute } = await import("./chat/Answer");
    expect(consoleRoute("/picker?event=1")).toBe("/picker?event=1");
    expect(consoleRoute("//evil.example/x")).toBeNull();
    expect(consoleRoute("javascript:alert(1)")).toBeNull();
    expect(consoleRoute("https://example.org")).toBeNull();
  });
});

describe("assistant pages", () => {
  it("lists conversations, opens one, renames and deletes it", async () => {
    mount(<ConversationsPage />, "/assistant/c/cv-overnight", "/assistant/c/:id");
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
    const list = await screen.findByRole("list", { name: "Conversations" });
    expect(within(list).getAllByRole("link")).toHaveLength(2);
    expect(within(list).getByRole("link", { name: /What happened overnight/ }).getAttribute("aria-current")).toBe("page");
    expect(await screen.findByRole("link", { name: "Source 2: Catalogue, last night" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "Suggested type" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Rename “RSAM trend this week”" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Title" }), { target: { value: "RSAM, ST01" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(calls.find((c) => c.method === "PATCH")?.body).toEqual({ title: "RSAM, ST01" }));
    expect(calls.find((c) => c.method === "PATCH")!.url).toBe("/api/assistant/v1/conversations/cv-rsam");

    fireEvent.click(screen.getByRole("button", { name: "Delete “RSAM trend this week”" }));
    fireEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(calls.some((c) => c.method === "DELETE" && c.url === "/api/assistant/v1/conversations/cv-rsam")).toBe(true));
  });

  it("rates an answer down with a reason", async () => {
    mount(<ConversationsPage />, "/assistant/c/cv-overnight", "/assistant/c/:id");
    fireEvent.click(await screen.findByRole("button", { name: "Poor answer" }));
    fireEvent.change(screen.getByRole("combobox", { name: "What was wrong?" }), { target: { value: "unsupported" } });
    await waitFor(() => expect(calls.find((c) => c.url.endsWith("/turns/tn-1/feedback"))?.body).toEqual({ rating: "down", reason: "unsupported" }));
  });

  it("shows usage totals and rows, and tells non-owners they cannot see it", async () => {
    mount(<UsagePage />);
    expect(await screen.findByText("160,000")).toBeTruthy();
    expect(screen.getByRole("table", { name: "Usage" })).toBeTruthy();
    expect(screen.getAllByText(/0\.83/).length).toBeGreaterThan(0);
    cleanup();
    override = (url) => (url.startsWith("/api/assistant/v1/usage") ? new Response(JSON.stringify({ error: "forbidden" }), { status: 403 }) : null);
    mount(<UsagePage />);
    expect(await screen.findByRole("heading", { name: "Only owners see usage" })).toBeTruthy();
  });

  it("edits the settings document and saves on top of the version read", async () => {
    mount(<SettingsPage />);
    fireEvent.click(await screen.findByRole("tab", { name: "Data and privacy" }));
    const days = await screen.findByRole("spinbutton", { name: "Conversations (days)" });
    fireEvent.change(days, { target: { value: "730" } });
    fireEvent.change(screen.getByRole("combobox", { name: "Page images" }), { target: { value: "on_request" } });
    fireEvent.click(screen.getByRole("tab", { name: "Limits" }));
    expect(screen.queryByRole("combobox", { name: "Page images" })).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: "Save" }));
    await waitFor(() => expect(calls.find((c) => c.method === "PUT")).toBeTruthy());
    const put = calls.find((c) => c.method === "PUT")!;
    expect(put.url).toBe("/api/assistant/v1/settings/default");
    expect(put.body).toMatchObject({
      version: 3,
      doc: { provider: { kind: "claude", platform: "anthropic" }, retention: { conversations_days: 730, usage_days: 0 }, egress: { images: "on_request" } },
    });
  });

  it("renders every page in Indonesian with one h1", async () => {
    setLocale("id");
    for (const [el, path, route] of [
      [<ConversationsPage key="c" />, "/assistant", "*"],
      [<UsagePage key="u" />, "/", "*"],
      [<SettingsPage key="s" />, "/", "*"],
    ] as const) {
      mount(el, path, route);
      await waitFor(() => expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1));
      cleanup();
    }
  });
});

describe("assistant app", () => {
  it("declares no permission that sends, approves, publishes, signs or classifies", () => {
    const declared = app.permissions ?? [];
    expect(declared).toContain("assistant.chat.use");
    expect(declared.filter((p) => /\.(send|approve|publish|sign|classify|review)$/.test(p) || p.startsWith("iam."))).toEqual([]);
  });

  it("has the contract's block and draft kinds, and a panel for the shell", () => {
    expect(BLOCK_KINDS).toEqual(["text", "table", "chart", "event_list", "map", "classification", "draft"]);
    expect(DRAFT_KINDS).toContain("obslog_entry");
    expect(app.assistantPanel).toBeTruthy();
  });
});
