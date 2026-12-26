import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, renderHook } from "@testing-library/react";
import { getToken, setToken } from "./api";
import { announceSessionExpired, SessionProvider, useSession } from "./session";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("signing out", () => {
  it("tells IAM who left, and forgets the token even when IAM is away", async () => {
    const fetched = vi.fn(async (_: string, _init: RequestInit) => Promise.reject(new Error("down")));
    vi.stubGlobal("fetch", fetched);
    setToken("mine");
    const { result } = renderHook(() => useSession(), { wrapper: SessionProvider });
    act(() => result.current.signOut());
    expect([result.current.token, getToken()]).toEqual([null, null]);
    await vi.waitFor(() => expect(fetched).toHaveBeenCalledTimes(1));
    const [path, init] = fetched.mock.calls[0]!;
    expect([path, init.method, new Headers(init.headers).get("Authorization")]).toEqual(["/api/iam/v1/auth/logout", "POST", "Bearer mine"]);
  });

  it("sends nothing when the session had already expired", () => {
    const fetched = vi.fn();
    vi.stubGlobal("fetch", fetched);
    setToken("old");
    const { result } = renderHook(() => useSession(), { wrapper: SessionProvider });
    act(() => announceSessionExpired());
    expect(result.current.token).toBeNull();
    expect(fetched).not.toHaveBeenCalled();
  });
});
