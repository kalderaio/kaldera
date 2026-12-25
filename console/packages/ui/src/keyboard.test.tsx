/**
 * Keyboard-only use of the dialog and table patterns (WAI-ARIA Authoring Practices: dialog (modal), sortable
 * table, radio selection). Every step uses the keyboard; nothing is clicked.
 */
import { describe, expect, it } from "vitest";
import { useState } from "react";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Dialog } from "./overlay/Dialog";
import { DataTable } from "./table";
import { Tabs } from "./primitives";

function DialogHarness() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open
      </button>
      <Dialog open={open} title="Edit site" onClose={() => setOpen(false)} footer={<button type="button">Save</button>}>
        <label>
          Name <input />
        </label>
      </Dialog>
    </>
  );
}

describe("Dialog, keyboard only", () => {
  it("opens with Enter, moves focus inside, traps Tab, closes with Escape and returns focus", async () => {
    const user = userEvent.setup();
    render(<DialogHarness />);
    const opener = screen.getByRole("button", { name: "Open" });
    opener.focus();
    await user.keyboard("{Enter}");
    const dialog = await screen.findByRole("dialog", { name: "Edit site" });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(document.activeElement).toBe(within(dialog).getByRole("textbox", { name: "Name" }));

    // Tab cycles inside the dialog and never reaches the page behind it.
    for (let i = 0; i < 6; i++) {
      await user.tab();
      expect(dialog.contains(document.activeElement)).toBe(true);
    }
    await user.tab({ shift: true });
    expect(dialog.contains(document.activeElement)).toBe(true);

    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(opener);
  });
});

/** A form whose state changes on every keystroke, with a select first: the shape of the maintenance-log form. */
function FormHarness() {
  const [summary, setSummary] = useState("");
  return (
    <Dialog open title="Add entry" onClose={() => undefined}>
      <label>
        Type <select><option>Visit</option></select>
      </label>
      <label>
        Summary <input value={summary} onChange={(e) => setSummary(e.target.value)} />
      </label>
    </Dialog>
  );
}

describe("Dialog, while typing", () => {
  it("keeps focus in the field being typed in when the form re-renders", async () => {
    const user = userEvent.setup();
    render(<FormHarness />);
    const field = screen.getByRole("textbox", { name: "Summary" });
    await user.click(field);
    await user.keyboard("Replaced battery");
    expect(document.activeElement).toBe(field);
    expect((field as HTMLInputElement).value).toBe("Replaced battery");
  });
});

type Row = { id: string; name: string; n: number };
const ROWS: Row[] = [
  { id: "a", name: "Alpha", n: 2 },
  { id: "b", name: "Bravo", n: 0 },
  { id: "c", name: "Charlie", n: 2 },
];

function TableHarness() {
  const [selected, setSelected] = useState<Row[]>([]);
  return (
    <>
      <DataTable
        label="Posts"
        items={ROWS}
        trackBy={(r) => r.id}
        rowLabel={(r) => r.name}
        selectionType="single"
        selectedItems={selected}
        onSelectionChange={setSelected}
        columns={[
          { id: "name", header: "Name", sortValue: (r) => r.name, cell: (r) => r.name },
          { id: "n", header: "Stations", sortValue: (r) => r.n, cell: (r) => r.n, align: "right" },
        ]}
      />
      <output>{selected[0]?.name ?? "none"}</output>
    </>
  );
}

describe("DataTable, keyboard only", () => {
  it("sorts from the column header with Enter and announces the order with aria-sort", async () => {
    const user = userEvent.setup();
    render(<TableHarness />);
    const table = screen.getByRole("table", { name: "Posts" });
    const sortName = within(table).getByRole("button", { name: /Name/ });
    sortName.focus();
    await user.keyboard("{Enter}");
    const header = sortName.closest("th")!;
    const first = header.getAttribute("aria-sort");
    expect(first === "ascending" || first === "descending").toBe(true);
    await user.keyboard("{Enter}");
    expect(header.getAttribute("aria-sort")).toBe(first === "ascending" ? "descending" : "ascending");
    const names = within(table).getAllByRole("row").slice(1).map((r) => within(r).getAllByRole("cell")[1]!.textContent);
    expect(names).toEqual(first === "ascending" ? ["Charlie", "Bravo", "Alpha"] : ["Alpha", "Bravo", "Charlie"]);
  });

  it("selects a row with Space on its labelled radio, and arrow keys move the selection", async () => {
    const user = userEvent.setup();
    render(<TableHarness />);
    const radio = screen.getByRole("radio", { name: /Alpha/ });
    radio.focus();
    await user.keyboard(" ");
    expect(screen.getByRole("status").textContent).toBe("Alpha");
    await user.keyboard("{ArrowDown}");
    await waitFor(() => expect(screen.getByRole("status").textContent).not.toBe("Alpha"));
  });
});

describe("Tabs, keyboard only", () => {
  function TabsHarness() {
    const [v, setV] = useState<"a" | "b" | "c">("a");
    return <Tabs label="Sections" value={v} onChange={setV} tabs={[{ id: "a", label: "One" }, { id: "b", label: "Two" }, { id: "c", label: "Three" }]} panelId="p" />;
  }
  it("has one tab stop, and arrows, Home and End move and select", async () => {
    const user = userEvent.setup();
    render(<TabsHarness />);
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((t) => t.tabIndex)).toEqual([0, -1, -1]);
    tabs[0]!.focus();
    await user.keyboard("{ArrowRight}");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Two" })));
    expect(screen.getByRole("tab", { name: "Two" }).getAttribute("aria-selected")).toBe("true");
    await user.keyboard("{End}");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Three" })));
    await user.keyboard("{Home}");
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("tab", { name: "One" })));
    expect(screen.getByRole("tab", { name: "One" }).id).toBe("p-tab-a");
  });
});

describe("Pipeline diagram, keyboard only", () => {
  it("tabs and arrows between nodes in reading order, and Enter opens a node", async () => {
    const { Pipeline } = await import("./visual/Pipeline");
    const opened: string[] = [];
    const user = userEvent.setup();
    render(
      <Pipeline
        label="Data path"
        columns={["Source", "Gateways", "Platform"]}
        nodes={[
          { id: "s", label: "Scream!", column: 0, status: "ok" },
          { id: "a", label: "Gateway A", column: 1, status: "ok", onActivate: () => opened.push("a") },
          { id: "b", label: "Gateway B", column: 1, status: "stopped", onActivate: () => opened.push("b") },
          { id: "i", label: "Ingest", column: 2, status: "ok" },
        ]}
        links={[
          { from: "s", to: "a", status: "ok" },
          { from: "s", to: "b", status: "stopped", label: "ConnectionLost · Acquisition" },
          { from: "a", to: "i", status: "ok" },
        ]}
      />,
    );
    const group = screen.getByRole("group", { name: "Data path" });
    const source = within(group).getByRole("img", { name: /Scream!/ });
    source.focus();
    await user.keyboard("{ArrowRight}");
    expect(document.activeElement?.getAttribute("aria-label")).toMatch(/^Gateway A/);
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement?.getAttribute("aria-label")).toMatch(/^Gateway B: Stopped/);
    await user.keyboard("{Enter}");
    expect(opened).toEqual(["b"]);
    await user.keyboard("{End}");
    expect(document.activeElement?.getAttribute("aria-label")).toMatch(/^Ingest/);
    await user.tab({ shift: true });
    expect(document.activeElement?.getAttribute("aria-label")).toMatch(/^Gateway B/);
    // The failed link is described in words.
    expect(screen.getByText(/Scream! to Gateway B: Stopped\. ConnectionLost · Acquisition/)).toBeTruthy();
  });
});

describe("StatusMatrix, keyboard only (ARIA grid)", () => {
  it("has one tab stop, moves with arrows, Home and End, and opens a cell with Enter", async () => {
    const { StatusMatrix } = await import("./visual/StatusMatrix");
    const opened: string[] = [];
    const user = userEvent.setup();
    render(
      <StatusMatrix
        label="Coverage"
        rowHeader="Station"
        rows={[{ key: "ST01", label: "ST01" }, { key: "ST02", label: "ST02" }]}
        columns={[{ key: "Z", label: "HHZ" }, { key: "N", label: "HHN" }, { key: "E", label: "HHE" }]}
        emptyLabel={(r, c) => `${r} ${c}: no stream`}
        cell={(r, c) =>
          r === "ST02" && c === "E"
            ? null
            : { parts: [{ key: "a", status: c === "N" ? "late" : "ok" }], label: `${r} ${c}`, detail: `FDSN:${r}:${c}`, onActivate: () => opened.push(`${r}${c}`) }
        }
      />,
    );
    const grid = screen.getByRole("grid", { name: "Coverage" });
    const focusables = grid.querySelectorAll("[tabindex='0']");
    expect(focusables).toHaveLength(1);
    (focusables[0] as HTMLElement).focus();
    await user.keyboard("{ArrowRight}");
    expect(document.activeElement?.getAttribute("aria-label")).toBe("ST01 N");
    expect(screen.getByText("FDSN:ST01:N")).toBeTruthy(); // the detail line follows focus
    await user.keyboard("{ArrowDown}{End}");
    expect(document.activeElement?.getAttribute("aria-label")).toBe("ST02 HHE: no stream");
    await user.keyboard("{Home}{Enter}");
    expect(opened).toEqual(["ST02Z"]);
    await user.keyboard("{Control>}{Home}{/Control}");
    expect(document.activeElement?.getAttribute("aria-label")).toBe("ST01 Z");
  });
});
