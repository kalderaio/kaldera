import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Dialog } from "./overlay/Dialog";
import { Select } from "./forms";
import { MultiSelect } from "./pick";
import { Field } from "./primitives";

afterEach(cleanup);
const stations = (n: number) => Array.from({ length: n }, (_, i) => ({ value: `ST${String(i + 1).padStart(3, "0")}`, label: `ST${String(i + 1).padStart(3, "0")}` }));

function One({ n, onPick = () => {} }: { n: number; onPick?: (v: string) => void }) {
  const [v, setV] = useState("ST001");
  return (
    <Field label="Station">
      <Select options={stations(n)} value={v} onChange={(e) => { setV(e.target.value); onPick(e.target.value); }} />
    </Field>
  );
}

function Many({ n, ...rest }: { n: number; max?: number; min?: number; initial?: string[] }) {
  const { initial = ["ST002"], ...limits } = rest;
  const [v, setV] = useState(initial);
  return (
    <>
      <MultiSelect label="Stations" options={stations(n)} value={v} onChange={setV} {...limits} />
      <output>{v.join(" ")}</output>
    </>
  );
}

describe("Select with many options", () => {
  it("stays native with few", () => {
    render(<One n={12} />);
    expect(screen.getByRole("combobox", { name: "Station" }).tagName).toBe("SELECT");
  });

  it("is searched and chosen by keyboard, and gives focus back", async () => {
    const onPick = vi.fn();
    const user = userEvent.setup();
    render(<One n={100} onPick={onPick} />);
    const button = screen.getByRole("combobox", { name: "Station" });
    expect(button.textContent).toContain("ST001");
    button.focus();
    await user.keyboard("{ArrowDown}");
    expect(screen.getAllByRole("option")).toHaveLength(100);
    await user.keyboard("04{ArrowDown}{Enter}");
    expect(onPick.mock.calls).toEqual([["ST040"]]);
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it("renders a window of a very long list and reaches its end", async () => {
    const onPick = vi.fn();
    const user = userEvent.setup();
    render(<One n={900} onPick={onPick} />);
    await user.click(screen.getByRole("combobox", { name: "Station" }));
    expect(screen.getAllByRole("option")).toHaveLength(200);
    await user.keyboard("ST900{Enter}");
    expect(onPick).toHaveBeenCalledWith("ST900");
  });

  it("closes alone on Escape inside a dialog", async () => {
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(<Dialog open title="Edit" onClose={onClose}><One n={40} /></Dialog>);
    await user.click(screen.getByRole("combobox", { name: "Station" }));
    expect(screen.getByRole("listbox")).toBeTruthy();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("does not reopen when it sits in a label", async () => {
    const user = userEvent.setup();
    render(<label>Station<Select options={stations(30)} value="ST001" onChange={() => {}} /></label>);
    await user.click(screen.getByRole("combobox", { name: /Station/ }));
    await user.click(screen.getByRole("option", { name: "ST005" }));
    expect(screen.queryByRole("listbox")).toBeNull();
  });
});

describe("MultiSelect", () => {
  it("lists the chosen first, filters, and keeps the options' order", async () => {
    const user = userEvent.setup();
    render(<Many n={40} initial={["ST030"]} />);
    await user.click(screen.getByRole("button", { name: "Stations: ST030 (1 of 40)" }));
    const panel = screen.getByRole("dialog", { name: "Stations" });
    expect(within(panel).getAllByRole("checkbox")[0]).toHaveProperty("checked", true);
    await user.type(within(panel).getByRole("searchbox"), "00");
    expect(within(panel).getAllByRole("checkbox")).toHaveLength(9);
    await user.click(within(panel).getByRole("button", { name: "Add matches" }));
    expect(screen.getByText(/^ST001 ST002 .* ST009 ST030$/)).toBeTruthy();
    await user.click(within(panel).getByRole("button", { name: "Remove matches" }));
    expect(screen.getByText("ST030", { selector: "output" })).toBeTruthy();
  });

  it("keeps to its limits", () => {
    render(<Many n={5} min={1} max={2} />);
    fireEvent.click(screen.getByRole("button", { name: /^Stations/ }));
    const box = (name: string) => screen.getByRole("checkbox", { name }) as HTMLInputElement;
    expect(screen.queryByRole("searchbox")).toBeNull();
    expect(box("ST002").disabled).toBe(true);
    fireEvent.click(box("ST001"));
    expect(box("ST002").disabled).toBe(false);
    expect(box("ST003").disabled).toBe(true);
    expect((screen.getByRole("button", { name: "All" }) as HTMLButtonElement).disabled).toBe(true);
  });
});
