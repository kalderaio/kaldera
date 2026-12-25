import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, screen, within } from "@testing-library/react";
import { renderBlock, stubFetch, viewBlock } from "../../test/render";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("event list block", () => {
  it("links each event to its page in the picker, with magnitude, depth and status", async () => {
    stubFetch();
    renderBlock(viewBlock("v3"));
    const list = await screen.findByRole("list", { name: "Largest events" });
    const links = within(list).getAllByRole("link");
    expect(links.map((a) => a.getAttribute("href"))).toEqual(["/picker/events/ev-0214", "/picker/events/ev-0213"]);
    expect(links[0]!.textContent).toContain("VTB");
    expect(links[0]!.textContent).toContain("ML 2.4");
    expect(links[0]!.textContent).toContain("3.2 km deep");
    expect(links[0]!.textContent).toContain("Reviewed");
    expect(links[1]!.textContent).toContain("Preliminary");
    expect(screen.getByText("Showing 2 of 23")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open in Picker" })).toBeTruthy();
  });

  it("shows an event without an id as plain text", async () => {
    stubFetch((url) => (url.endsWith("/blocks/v3/data") ? new Response(JSON.stringify({ data: [{ time: "2026-12-20T05:00:00Z", type: "RF" }], total: 1, truncated: false, hash: "h" }), { status: 200 }) : null));
    renderBlock(viewBlock("v3"));
    const list = await screen.findByRole("list", { name: "Largest events" });
    expect(within(list).queryByRole("link")).toBeNull();
    expect(list.textContent).toContain("RF");
  });
});
