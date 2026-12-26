import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { ApiError, apiFetch, errorText } from "./api";

afterEach(() => vi.unstubAllGlobals());

describe("API errors and bodies", () => {
  it("shows the message of a JSON error body, and plain text as it is", () => {
    expect(errorText('{"error":"say why the file is removed"}')).toBe("say why the file is removed");
    expect(errorText('{"message":"nope"}')).toBe("nope");
    expect(errorText("upstream timeout\n")).toBe("upstream timeout");
    expect(errorText("{not json")).toBe("{not json");
  });

  it("keeps the content type a caller declares, and sends JSON otherwise", async () => {
    const seen: (string | null)[] = [];
    vi.stubGlobal("fetch", async (_: string, init: RequestInit) => {
      seen.push(new Headers(init.headers).get("Content-Type"));
      return new Response("{}", { status: 200 });
    });
    await apiFetch("/x", z.unknown(), { method: "POST", headers: { "Content-Type": "image/jpeg" }, body: new Blob(["x"]) });
    await apiFetch("/x", z.unknown(), { method: "POST", body: "{}" });
    expect(seen).toEqual(["image/jpeg", "application/json"]);
  });
});

describe("a refused request", () => {
  const refused = async (body: string, headers: Record<string, string> = {}) => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(body, { status: 400, headers })));
    return apiFetch("/api/gas/v1/x", z.unknown()).then(() => null, (e: unknown) => (e instanceof ApiError ? e : null));
  };

  it("keeps the code, the field and the request's ID", async () => {
    expect(await refused('{"error":"days must be from 1 to 30","code":"invalid_field","request_id":"9f2c","field":"days"}')).toMatchObject({
      message: "days must be from 1 to 30", code: "invalid_field", field: "days", requestId: "9f2c",
    });
  });

  it("takes the ID from the header when a service sends no body for it", async () => {
    expect(await refused("bad", { "X-Request-Id": "abcd" })).toMatchObject({ message: "bad", code: "", field: "", requestId: "abcd" });
  });
});
