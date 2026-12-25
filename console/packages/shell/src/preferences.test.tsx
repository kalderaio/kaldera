import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setToken } from "@openkaldera/sdk";
import { useFavorites } from "./preferences";

type Call = { method: string; url: string; body?: unknown };

function server(initial: string[] | undefined, refuse = false) {
  let favorites = initial;
  const calls: Call[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ method, url, body });
      if (url === "/api/iam/v1/me" && method === "GET") {
        const me = { principal: "user:a@x.test", subject: "a@x.test", kind: "user", ...(favorites ? { favorite_apps: favorites } : {}) };
        return new Response(JSON.stringify(me), { status: 200 });
      }
      if (url === "/api/iam/v1/me/favorites" && method === "PUT") {
        if (refuse) return new Response(JSON.stringify({ error: "could not save" }), { status: 500 });
        favorites = (body as { apps: string[] }).apps;
        return new Response(JSON.stringify({ apps: favorites }), { status: 200 });
      }
      return new Response("", { status: 404 });
    }),
  );
  return { calls, current: () => favorites };
}

function wrapper({ children }: { children: ReactNode }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
}

describe("favourite apps", () => {
  beforeEach(() => {
    localStorage.clear();
    setToken("test-token");
  });
  afterEach(() => vi.unstubAllGlobals());

  it("come from the account and changes are saved to it", async () => {
    const s = server(["picker"]);
    const { result } = renderHook(() => useFavorites(), { wrapper });
    await waitFor(() => expect(result.current[0]).toEqual(["picker"]));
    act(() => result.current[1]("planner"));
    await waitFor(() => expect(result.current[0]).toEqual(["picker", "planner"]));
    await waitFor(() => expect(s.current()).toEqual(["picker", "planner"]));
    act(() => result.current[1]("picker"));
    await waitFor(() => expect(s.current()).toEqual(["planner"]));
    expect(localStorage.getItem("kal.favorites")).toBeNull();
  });

  it("undoes a change the account refuses", async () => {
    const s = server(["picker"], true);
    const { result } = renderHook(() => useFavorites(), { wrapper });
    await waitFor(() => expect(result.current[0]).toEqual(["picker"]));
    act(() => result.current[1]("planner"));
    await waitFor(() => expect(s.calls.some((c) => c.method === "PUT")).toBe(true));
    await waitFor(() => expect(result.current[0]).toEqual(["picker"]));
    expect(s.current()).toEqual(["picker"]);
  });

  it("carries this browser's favourites over to an account that has none, once", async () => {
    localStorage.setItem("kal.favorites", JSON.stringify(["live", "picker"]));
    const s = server([]);
    const { result } = renderHook(() => useFavorites(), { wrapper });
    await waitFor(() => expect(s.current()).toEqual(["live", "picker"]));
    expect(result.current[0]).toEqual(["live", "picker"]);
    expect(JSON.parse(localStorage.getItem("kal.favorites") ?? "[]")).toEqual([]);
  });

  it("keeps the account's favourites over this browser's old ones", async () => {
    localStorage.setItem("kal.favorites", JSON.stringify(["live"]));
    const s = server(["planner"]);
    const { result } = renderHook(() => useFavorites(), { wrapper });
    await waitFor(() => expect(result.current[0]).toEqual(["planner"]));
    expect(s.calls.some((c) => c.method === "PUT")).toBe(false);
    expect(JSON.parse(localStorage.getItem("kal.favorites") ?? "[]")).toEqual([]);
  });
});
