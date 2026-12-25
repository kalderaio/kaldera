import { vi } from "vitest";
import { render } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ShellContext, type ShellContextValue } from "@openkaldera/app-sdk";
import { forgetAppTokens, setToken } from "@openkaldera/sdk";
import type { Block } from "../contract_gen";
import { BlockView, type ViewBlock } from "../chat/blocks/BlockView";
import { assistantApi, VIEWS } from "./fixtures";

export type Call = { url: string; method: string; headers: Headers };

/** Stubs fetch with the assistant's fixtures (or `override`) and records each call. */
export function stubFetch(override?: (url: string) => Response | null): Call[] {
  const calls: Call[] = [];
  setToken("test-token");
  forgetAppTokens();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.pathname + input.search : input.url;
      calls.push({ url, method: (init.method ?? "GET").toUpperCase(), headers: new Headers(init.headers) });
      return override?.(url) ?? assistantApi(url) ?? new Response(JSON.stringify({ error: "not found" }), { status: 404 });
    }),
  );
  return calls;
}

export const viewBlock = (id: string) => VIEWS.turns[0]!.blocks.find((b) => b.id === id) as unknown as ViewBlock;

const shell = { catalog: { apps: [{ id: "rsam", name: "RSAM", basePath: "/rsam" }, { id: "picker", name: "Picker", basePath: "/picker" }], external: [] } } as unknown as ShellContextValue;

export function renderBlock(block: Block | ViewBlock, opts: { conversation?: string | null; qc?: QueryClient; rows?: Parameters<typeof BlockView>[0]["rows"] } = {}) {
  const qc = opts.qc ?? new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const r = render(
    <QueryClientProvider client={qc}>
      <ShellContext.Provider value={shell}>
        <MemoryRouter>
          <BlockView block={block as ViewBlock} conversation={opts.conversation === undefined ? "cv-views" : opts.conversation} rows={opts.rows} />
        </MemoryRouter>
      </ShellContext.Provider>
    </QueryClientProvider>,
  );
  return { ...r, qc };
}
