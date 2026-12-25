import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { apiFetch, errorText } from "./api";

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
