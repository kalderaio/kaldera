import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter, Route, Routes } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ShellContext, type ShellContextValue } from "@openkaldera/app-sdk";
import { MockApi, setToken } from "@openkaldera/sdk";
import { resetBroadcastMock } from "../mock";
import { fromAssistantDraft } from "./assistantDraft";
import { ComposePage } from "./ComposePage";
import { blankDraft } from "./draft";

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });

const FIELDS = {
  title: "Volcano 1 ash advisory",
  priority: "advisory",
  channels: ["email", "fax"],
  language_mode: "id",
  content: [{ language: "id", email_subject: "Abu Volcano 1", email_body: "Hujan abu tipis.", whatsapp_body: 5 }, { language: "fr", email_body: "x" }],
  variables: { volcano: "Volcano 1", n: 3 },
  request_ack: true,
  audience: { groups: ["g-staff"] },
};

let draft: { body: unknown; status: number } = { body: null, status: 200 };

beforeAll(() => {
  setToken("test");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const q = new URLSearchParams(url.split("?")[1] ?? "");
      if (url.startsWith("/api/iam/v1/me/permissions"))
        return json({ results: q.getAll("resource").flatMap((resource) => q.getAll("permission").map((permission) => ({ resource, permission, allowed: true }))) });
      if (url.startsWith("/api/iam/v1/tokens:exchange")) return json({ token: "assistant-token", expires_at: new Date(Date.now() + 900_000).toISOString() });
      if (url.startsWith("/api/assistant/v1/drafts/d-1")) return json(draft.body, draft.status);
      return new Response("{}", { status: 404 });
    }),
  );
});
afterAll(() => vi.unstubAllGlobals());
beforeEach(() => {
  cleanup();
  resetBroadcastMock();
});

/** The writes the page makes to the broadcast service, leaving out the read-only reach preview. */
function watchWrites() {
  const spy = vi.spyOn(MockApi.prototype, "handle");
  return () => spy.mock.calls.filter(([url, init]) => (init?.method ?? "GET") !== "GET" && !String(url).includes("/audience/preview")).map(([url, init]) => ({ url: String(url), method: init?.method, body: JSON.parse(String(init?.body ?? "null")) }));
}

function renderAt(path: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, refetchInterval: false } } });
  const shell = { app: null, user: { subject: "a@x", principal: "user:a@x" }, notify: vi.fn(), navigate: () => {} } as unknown as ShellContextValue;
  render(
    <QueryClientProvider client={qc}>
      <ShellContext.Provider value={shell}>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="/broadcast/compose" element={<ComposePage />} />
            <Route path="/broadcast/compose/:id" element={<ComposePage />} />
          </Routes>
        </MemoryRouter>
      </ShellContext.Provider>
    </QueryClientProvider>,
  );
}

describe("fromAssistantDraft", () => {
  it("copies known fields of the right type, never the audience", () => {
    const base = blankDraft("Asia/Jakarta");
    const out = fromAssistantDraft({ ...FIELDS, priority: "urgent", cap: { event: "Ash", severity: "bad", expires: null }, scheduled_at: "soon", fallback_sms: "yes" }, base);
    expect(out).toMatchObject({ title: "Volcano 1 ash advisory", priority: "routine", channels: ["email"], language_mode: "id", variables: { volcano: "Volcano 1" }, request_ack: true, fallback_sms: false, scheduled_at: null });
    expect(out.cap).toEqual({ event: "Ash", severity: "moderate", urgency: "expected", certainty: "observed", area: "", expires: null, instruction: "" });
    expect(out.content).toEqual([{ language: "id", email_subject: "Abu Volcano 1", email_body: "Hujan abu tipis.", whatsapp_body: "", whatsapp_approval: "not_submitted", whatsapp_reason: "", sms_body: "", telegram_body: "" }]);
    expect(out.audience).toEqual(base.audience);
  });
});

describe("compose from an assistant draft", () => {
  it("fills the wizard and says so, and saves only when the person saves", async () => {
    draft = { body: { id: "d-1", kind: "broadcast", title: "Ash advisory", fields: FIELDS }, status: 200 };
    const writes = watchWrites();
    renderAt("/broadcast/compose?assistantDraft=d-1");
    expect(await screen.findByText("Filled in from the assistant's draft “Ash advisory”", {}, { timeout: 8000 })).toBeTruthy();
    expect((screen.getByLabelText("Title") as HTMLInputElement).value).toBe("Volcano 1 ash advisory");
    fireEvent.click(screen.getByRole("button", { name: "Next: Channels" }));
    expect(((await screen.findByRole("checkbox", { name: /Email/ })) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Next: Message" }));
    expect(((await screen.findByLabelText("Subject")) as HTMLInputElement).value).toBe("Abu Volcano 1");
    await new Promise((r) => setTimeout(r, 50));
    expect(writes()).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(writes().length).toBe(1));
    expect(writes()[0]).toMatchObject({ method: "POST", url: "/api/broadcast/v1/broadcasts", body: { title: "Volcano 1 ash advisory", audience: { groups: [] } } });
  }, 30_000);

  it("keeps the empty form and warns when the draft is for another form or cannot be read", async () => {
    draft = { body: { id: "d-1", kind: "vona", title: "", fields: FIELDS }, status: 200 };
    renderAt("/broadcast/compose?assistantDraft=d-1");
    expect(await screen.findByText("That assistant draft is not for this form", {}, { timeout: 8000 })).toBeTruthy();
    expect((screen.getByLabelText("Title") as HTMLInputElement).value).toBe("");
    cleanup();
    draft = { body: { error: "gone" }, status: 404 };
    renderAt("/broadcast/compose?assistantDraft=d-1");
    expect(await screen.findByText("The assistant's draft could not be loaded", {}, { timeout: 8000 })).toBeTruthy();
    expect((screen.getByLabelText("Title") as HTMLInputElement).value).toBe("");
  });
});
