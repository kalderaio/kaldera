import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ShellContext, type ShellContextValue } from "@openkaldera/app-sdk";
import { MockApi, registerMockApi, setToken } from "@openkaldera/sdk";
import { OperationRow } from "./api/Operation";
import { toService } from "./api/openapi";

const service = toService(
  {
    id: "pagetest",
    api: { base: "/api/pagetest", routes: [] },
    doc: {
      info: { title: "kaldera pagetest API", version: "1.0.0" },
      paths: {
        "/v1/items/{id}": {
          get: { operationId: "getItem", summary: "One item", parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" }, example: "i-1" }], responses: { "200": { description: "OK" } } },
          delete: { operationId: "deleteItem", summary: "Delete it", parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }], responses: { "204": { description: "Gone" } } },
        },
      },
    },
  },
  new Set(),
);

function mount(key: string) {
  const op = service.operations.find((o) => o.key === key)!;
  const shell = { app: { id: "developer", basePath: "/developer" }, notify: vi.fn(), navigate: vi.fn() } as unknown as ShellContextValue;
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ShellContext.Provider value={shell}>
        <MemoryRouter>
          <ul>
            <OperationRow service={service} op={op} open onToggle={() => {}} />
          </ul>
        </MemoryRouter>
      </ShellContext.Provider>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("try it", () => {
  it("sends a GET with the filled path and shows status and the JSON", async () => {
    setToken("t");
    registerMockApi(new MockApi("/api/pagetest").get("/v1/items/{id}", ({ params }) => ({ id: params.id, ok: true })));
    mount("getItem");
    fireEvent.click(screen.getByRole("button", { name: /^(Send request|Kirim permintaan)$/ }));
    expect(await screen.findByText(/^200/)).toBeTruthy();
    expect(document.body.textContent).toContain('"id": "i-1"');
  });

  it("shows a mutating call as curl and never sends it", () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    mount("deleteItem");
    expect(screen.queryByRole("button", { name: /^(Send request|Kirim permintaan)$/ })).toBeNull();
    expect(document.body.textContent).toContain("curl -X DELETE");
    expect(document.body.textContent).toContain("Bearer $KALDERA_TOKEN");
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
