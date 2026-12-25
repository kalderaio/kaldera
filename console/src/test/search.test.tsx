/** The header search over the console's real apps. */
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SessionProvider } from "@openkaldera/sdk";
import { AppRegistry } from "../../packages/shell/src/registry";
import { CommandPalette } from "../../packages/shell/src/CommandPalette";
import { FIRST_PARTY_APPS } from "../apps";

async function search(query: string) {
  vi.stubGlobal("fetch", vi.fn(async () => new Response("unavailable", { status: 503 })));
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <SessionProvider>
        <MemoryRouter>
          <CommandPalette open onClose={() => {}} registry={new AppRegistry(FIRST_PARTY_APPS)} />
        </MemoryRouter>
      </SessionProvider>
    </QueryClientProvider>,
  );
  await userEvent.type(screen.getByRole("combobox"), query);
  return screen.queryAllByRole("option").map((o) => o.querySelector("span")!.textContent);
}

describe("header search", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it.each([
    ["iam", "Identity & access"], // a keyword, not in any name
    ["users", "Identity & access: Users"],
    ["identiti", "Identity & access"], // a typo
    ["thermal", "Thermal"],
  ])("%s finds %s first", async (query, first) => {
    const found = await search(query);
    expect(found[0]).toBe(first);
  });
});
