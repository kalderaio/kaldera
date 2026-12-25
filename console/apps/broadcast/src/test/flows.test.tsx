/** Key flows on the mock service, as an operator who may do everything: compose and send, bulk labels, import. */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ShellContext, type ShellContextValue } from "@kalderaio/app-sdk";
import { setToken } from "@kalderaio/sdk";
import { resetBroadcastMock } from "../mock";
import { ComposePage } from "../compose/ComposePage";
import { BroadcastPage } from "../broadcasts/BroadcastPage";
import { ContactsPage } from "../contacts/ContactsPage";
import { ImportPage } from "../contacts/ImportPage";

const notify = vi.fn();

function Where() {
  const l = useLocation();
  return <output data-testid="where">{l.pathname}</output>;
}

function renderAt(path: string, routes: { path: string; element: ReactNode }[]) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, refetchInterval: false } } });
  const shell = { app: null, user: { subject: "admin@kaldera.local", principal: "user:admin@kaldera.local" }, notify, navigate: () => {} } as unknown as ShellContextValue;
  return render(
    <QueryClientProvider client={qc}>
      <ShellContext.Provider value={shell}>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            {routes.map((r) => (
              <Route key={r.path} path={r.path} element={r.element} />
            ))}
          </Routes>
          <Where />
        </MemoryRouter>
      </ShellContext.Provider>
    </QueryClientProvider>,
  );
}

beforeAll(() => {
  setToken("test");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const q = new URLSearchParams(url.split("?")[1] ?? "");
      if (url.startsWith("/api/iam/v1/me/permissions"))
        return new Response(JSON.stringify({ results: q.getAll("resource").flatMap((resource) => q.getAll("permission").map((permission) => ({ resource, permission, allowed: true }))) }), { status: 200, headers: { "Content-Type": "application/json" } });
      return new Response("{}", { status: 404 });
    }),
  );
});
afterAll(() => vi.unstubAllGlobals());
beforeEach(() => {
  resetBroadcastMock();
  notify.mockClear();
});

describe("compose and send", () => {
  it("writes an email to a group, reviews the reach, sends it and lands on its delivery page", async () => {
    renderAt("/broadcast/compose?group=g-staff", [
      { path: "/broadcast/compose", element: <ComposePage /> },
      { path: "/broadcast/compose/:id", element: <ComposePage /> },
      { path: "/broadcast/broadcasts/:id", element: <BroadcastPage /> },
    ]);
    fireEvent.change(await screen.findByLabelText("Title"), { target: { value: "Staff notice" } });
    expect((await screen.findByRole("button", { name: /Observatory staff/ })).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Next: Channels" }));
    const email = await screen.findByRole("checkbox", { name: /Email/ });
    fireEvent.click(email);
    fireEvent.click(screen.getByRole("button", { name: "Next: Message" }));
    fireEvent.change(await screen.findByLabelText("Subject"), { target: { value: "Shift change" } });
    fireEvent.change(screen.getByLabelText("Body"), { target: { value: "Dear {{name}}, the night shift starts at 20.00." } });
    fireEvent.click(screen.getByRole("button", { name: "Next: Review and send" }));
    const send = await screen.findByRole("button", { name: /^Send to \d+ recipients?$/ });
    await waitFor(() => expect(send.getAttribute("aria-disabled")).toBeNull());
    fireEvent.click(send);
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Send now" }));
    await waitFor(() => expect(screen.getByTestId("where").textContent).toMatch(/^\/broadcast\/broadcasts\/bc-/));
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ type: "success", header: "Sending" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Staff notice" })).toBeTruthy();
  }, 30_000);

  it("refuses to send without a title and says why", async () => {
    renderAt("/broadcast/compose", [{ path: "/broadcast/compose", element: <ComposePage /> }]);
    fireEvent.click(await screen.findByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(notify).toHaveBeenCalledWith(expect.objectContaining({ type: "error" })));
    expect(screen.getAllByText("Give the broadcast a title.").length).toBeGreaterThan(0);
  });
});

describe("contacts", () => {
  it("adds selected contacts to a group in one go", async () => {
    renderAt("/broadcast/contacts", [{ path: "/broadcast/contacts", element: <ContactsPage /> }]);
    fireEvent.click(await screen.findByRole("checkbox", { name: "Select Andi Saputra" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Select AKP Dimas Prakoso" }));
    expect(screen.getByText("2 selected")).toBeTruthy();
    fireEvent.change(screen.getByRole("combobox", { name: "Add to group…" }), { target: { value: "g-media" } });
    await waitFor(() => expect(notify).toHaveBeenCalledWith(expect.objectContaining({ header: "2 contacts added to Media" })));
  });
});

describe("import", () => {
  it("reads pasted rows, matches the columns, flags known contacts and imports the new ones", async () => {
    renderAt("/broadcast/contacts/import", [{ path: "/broadcast/contacts/import", element: <ImportPage /> }]);
    const csv = "Nama,Instansi,No HP,Grup\nWulan Pertiwi,Village 1 Office,0812-0000-2001,Village heads\nRina K,DMO,0812-0000-1001,\nNo Phone,,abc,\n";
    fireEvent.change(await screen.findByLabelText("Rows, with the header first"), { target: { value: csv } });
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect((await screen.findByRole("combobox", { name: "Field for column No HP" }) as HTMLSelectElement).value).toBe("phone");
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(await screen.findByText("Already known as Rina Kusumawati")).toBeTruthy();
    expect(screen.getByText("Phone number not valid")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Import 2 rows" }));
    expect(await screen.findByRole("heading", { name: "Import finished" })).toBeTruthy();
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ header: "1 added, 0 updated" }));
  });
});
