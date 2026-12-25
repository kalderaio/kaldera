import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { renderBlock, stubFetch, viewBlock } from "../../test/render";
import { toTsv } from "./rows";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("table block", () => {
  it("shows the rows in a data table, links only console routes, and names the target app", async () => {
    stubFetch();
    renderBlock(viewBlock("v2"));
    const table = await screen.findByRole("table", { name: "Events by type" });
    expect(within(table).getByRole("button", { name: /Largest \(M\)/ })).toBeTruthy();
    expect(within(table).getByText("17")).toBeTruthy();
    expect(within(table).getByRole("link", { name: "/picker/events?type=MP" }).getAttribute("href")).toBe("/picker/events?type=MP");
    expect(within(table).queryByRole("link", { name: "https://example.org/rf" })).toBeNull();
    expect(within(table).getByText("https://example.org/rf")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open in Picker" }).getAttribute("href")).toBe("/picker/events?volcano=volcano1");
    expect(screen.getByText("17 MP, 4 VTB, 2 RF")).toBeTruthy();
  });

  it("copies the rows as tab-separated text", async () => {
    stubFetch();
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    renderBlock(viewBlock("v2"));
    await screen.findByRole("table", { name: "Events by type" });
    fireEvent.click(screen.getByRole("button", { name: "Copy the rows of Events by type" }));
    await waitFor(() => expect(writeText).toHaveBeenCalled());
    const text = (writeText.mock.calls[0] as unknown as [string])[0];
    const lines = text.split("\n");
    expect(lines[0]).toBe("Type\tCount\tLargest (M)\tLast\tOpen");
    expect(lines[1]).toMatch(/^MP\t17\t1\.8\t2026-12-20T05:20:00\.000Z\t\/picker\/events\?type=MP$/);
    expect(lines).toHaveLength(4);
  });

  it("downloads the CSV with the same authorisation, named after the title", async () => {
    const calls = stubFetch();
    const created = vi.fn(() => "blob:csv");
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: created, revokeObjectURL: vi.fn() }));
    const names: string[] = [];
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      names.push(this.download);
    });
    renderBlock(viewBlock("v2"));
    await screen.findByRole("table", { name: "Events by type" });
    fireEvent.click(screen.getByRole("button", { name: "Download Events by type as CSV" }));
    await waitFor(() => expect(names).toEqual(["events-by-type.csv"]));
    const call = calls.find((c) => c.url.endsWith("/blocks/v2/export.csv"))!;
    expect(call.url).toBe("/api/assistant/v1/conversations/cv-views/blocks/v2/export.csv");
    expect(call.headers.get("Authorization")).toMatch(/^Bearer /);
    expect(created).toHaveBeenCalled();
    click.mockRestore();
  });

  it("says how many rows are shown when the service left some out", async () => {
    stubFetch((url) =>
      url.endsWith("/blocks/v2/data") ? new Response(JSON.stringify({ data: [{ type: "MP", count: 1 }], total: 340, truncated: true, hash: "h" }), { status: 200 }) : null,
    );
    renderBlock(viewBlock("v2"));
    expect(await screen.findByText("Showing 1 of 340")).toBeTruthy();
  });

  it("escapes tabs and newlines in copied values", () => {
    expect(toTsv([{ key: "a", label: "A" }], [{ a: "x\ty\nz" }, { a: null }])).toBe("A\nx y z\n");
  });
});
