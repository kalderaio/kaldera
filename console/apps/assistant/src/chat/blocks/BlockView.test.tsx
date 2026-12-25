import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { QueryClient } from "@tanstack/react-query";
import { keys } from "../../api";
import { renderBlock, stubFetch, viewBlock } from "../../test/render";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("view block data", () => {
  it("says when the data changed since the answer and switches to the stored values", async () => {
    stubFetch();
    renderBlock(viewBlock("v2"));
    const region = await screen.findByRole("region", { name: "Table: Events by type" });
    const status = (await within(region).findByText(/^Data changed since/)).closest("[role=status]")!;
    expect(status.textContent).toMatch(/^Data changed since 20 Dec 2026, 05:40:00 UTC$/);
    const table = within(region).getByRole("table");
    expect(within(table).getAllByRole("row")).toHaveLength(4);

    fireEvent.click(within(region).getByRole("button", { name: "Show values at answer time" }));
    expect(status.textContent).toContain("Values at answer time");
    expect(within(within(region).getByRole("table")).getAllByRole("row")).toHaveLength(3);
    expect(within(region).getByText("15")).toBeTruthy();

    fireEvent.click(within(region).getByRole("button", { name: "Show current values" }));
    expect(within(within(region).getByRole("table")).getAllByRole("row")).toHaveLength(4);
  });

  it.each([
    [403, "You may no longer read this data."],
    [404, "This data is no longer there."],
    [502, "The service did not answer. Try again later."],
  ])("a %i reads as a short message in the block", async (status, text) => {
    stubFetch((url) => (url.includes("/blocks/") ? new Response(JSON.stringify({ error: "x" }), { status }) : null));
    renderBlock(viewBlock("v1"));
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(text);
    expect(!!within(alert).queryByRole("button", { name: "Try again" })).toBe(status === 502);
  });

  it("draws streamed rows at once and reads the seeded cache instead of the service", async () => {
    const calls = stubFetch();
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const rows = { data: [{ type: "MP", count: 3 }], total: 1, truncated: false };
    qc.setQueryData(keys.blockData("cv-views", "v2"), { ...rows, hash: "h", changed_since: null });
    renderBlock(viewBlock("v2"), { qc, rows });
    expect(within(screen.getByRole("table")).getByText("3")).toBeTruthy();
    expect(calls.some((c) => c.url.includes("/blocks/"))).toBe(false);
    cleanup();
    renderBlock(viewBlock("v2"), { conversation: null, rows });
    expect(within(screen.getByRole("table")).getByText("3")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /as CSV$/ })).toBeNull();
  });
});
