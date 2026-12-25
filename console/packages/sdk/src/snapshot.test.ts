import { afterEach, describe, expect, it } from "vitest";
import { setToken, clearToken } from "./api";
import { clearBrowserData } from "./session";
import { identityKey, saveSnapshot, snapshotOptions, withSnapshot } from "./snapshot";

const claims = (o: object) => btoa(JSON.stringify(o)).replace(/=+$/, "") + ".sig";

describe("query snapshots", () => {
  afterEach(() => {
    clearToken();
    localStorage.clear();
  });

  it("returns the last answer as stale initial data, per person", async () => {
    setToken(claims({ sub: "ana", kind: "user" }));
    expect(snapshotOptions("streams")).toEqual({});
    await withSnapshot("streams", async () => ({ streams: [1, 2] }))();
    expect(snapshotOptions("streams")).toEqual({ initialData: { streams: [1, 2] }, initialDataUpdatedAt: 0 });
    // Someone else on the same browser does not get it.
    setToken(claims({ sub: "budi", kind: "user" }));
    expect(snapshotOptions("streams")).toEqual({});
  });

  it("keys a principal by who it is, not by token, and forgets everything on sign-out", async () => {
    expect(identityKey(claims({ sub: "ana", kind: "user", iat: 1 }))).toBe(identityKey(claims({ sub: "ana", kind: "user", iat: 2 })));
    expect(identityKey(claims({ sub: "ana", kind: "user" }))).not.toBe(identityKey(claims({ sub: "ana", kind: "exchange", aud: "x" })));
    setToken("opaque-token");
    saveSnapshot("x", { a: 1 });
    expect(snapshotOptions("x").initialData).toEqual({ a: 1 });
    await clearBrowserData();
    expect(snapshotOptions("x")).toEqual({});
  });
});
