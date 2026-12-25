/**
 * The channel drawer with the keyboard only: the tree pattern (arrows, Right/Left, Space, C), tri-state
 * station rows, the cap, filters and Escape returning focus.
 */
import { describe, expect, it, vi } from "vitest";
import { useRef, useState } from "react";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { toChannel, type StreamInfo } from "@openkaldera/sdk";
import { ChannelDrawer } from "./ChannelDrawer";

const s = (sta: string, cha: string, loc = "00"): StreamInfo => ({
  sid: `FDSN:XX_${sta}_${loc}_${cha.split("").join("_")}`,
  network: "XX",
  station: sta,
  location: loc,
  channel: cha,
  kind: "waveform",
  sample_rate: 100,
  sensor: "",
});
const CHANNELS = [s("ST01", "HHZ"), s("ST01", "HHN"), s("ST01", "HHE"), s("ST02", "HHZ"), s("ST02", "HHN"), s("ST02", "HHE"), s("GWA", "LYC", "")].map(toChannel);

function Harness({ initial = [] as string[], onChange = vi.fn() }) {
  const [selected, setSelected] = useState<string[]>(initial);
  const [open, setOpen] = useState(true);
  const opener = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button ref={opener} type="button" onClick={() => setOpen(true)}>
        Add channels
      </button>
      <output data-testid="sel">{selected.join(" ")}</output>
      <ChannelDrawer
        open={open}
        onClose={() => setOpen(false)}
        returnFocus={opener}
        channels={CHANNELS}
        sites={new Map([["XX.ST02", "Crater rim"]])}
        online={null}
        selected={selected}
        onChange={(next) => {
          onChange(next);
          setSelected(next);
        }}
        minutes={5}
        codes={[]}
        onLoadView={() => {}}
      />
    </>
  );
}

describe("ChannelDrawer", () => {
  it("is a non-modal dialog that focuses search, and Escape closes it and returns focus", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const dialog = screen.getByRole("dialog", { name: "Channels" });
    expect(dialog.getAttribute("aria-modal")).toBe("false");
    await waitFor(() => expect(document.activeElement).toBe(within(dialog).getByRole("searchbox")));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Add channels" }));
  });

  it("hides canaries by default (seismic instruments only) and searches site names", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    expect(screen.queryByRole("treeitem", { name: /GWA/ })).toBeNull();
    await user.click(within(screen.getByRole("group", { name: "Instrument" })).getByRole("button", { name: "Other" }));
    expect(screen.getByRole("treeitem", { name: /GWA/ })).toBeTruthy();
    await user.clear(screen.getByRole("searchbox"));
    await user.type(screen.getByRole("searchbox"), "crater");
    const items = screen.getAllByRole("treeitem");
    expect(items[0]!.getAttribute("aria-label")).toBe("XX.ST02, Crater rim");
    expect(items.filter((i) => i.getAttribute("aria-level") === "2")).toHaveLength(3); // a search opens matching stations
  });

  it("navigates the tree with the keyboard; station rows are tri-state", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const station = screen.getByRole("treeitem", { name: "XX.ST01" });
    station.focus();
    await user.keyboard("{ArrowRight}"); // open
    await waitFor(() => expect(station.getAttribute("aria-expanded")).toBe("true"));
    await user.keyboard("{ArrowRight}"); // to the first channel
    await waitFor(() => expect(document.activeElement?.getAttribute("aria-label")).toBe("FDSN:XX_ST01_00_H_H_Z"));
    await user.keyboard(" ");
    expect(screen.getByRole("treeitem", { name: "XX.ST01" }).getAttribute("aria-checked")).toBe("mixed");
    await user.keyboard("{ArrowLeft}"); // back to the station
    await waitFor(() => expect(document.activeElement?.getAttribute("aria-label")).toBe("XX.ST01"));
    await user.keyboard(" "); // mixed → all
    expect(screen.getByRole("treeitem", { name: "XX.ST01" }).getAttribute("aria-checked")).toBe("true");
    await user.keyboard(" "); // all → none
    expect(screen.getByRole("treeitem", { name: "XX.ST01" }).getAttribute("aria-checked")).toBe("false");
    await user.keyboard("{End}{c}"); // C: 3 components of the station of the last row (ST02)
    expect(screen.getByTestId("sel").textContent?.split(" ")).toHaveLength(3);
  });

  it("enforces the 48-channel cap and says what did not fit", async () => {
    const user = userEvent.setup();
    const full = Array.from({ length: 47 }, (_, i) => `FDSN:XX_F${i}_00_H_H_Z`);
    render(<Harness initial={full} />);
    const station = screen.getByRole("treeitem", { name: "XX.ST01" });
    station.focus();
    await user.keyboard(" ");
    expect(screen.getByTestId("sel").textContent?.split(" ")).toHaveLength(48);
    expect(within(screen.getByRole("dialog")).getByRole("status").textContent).toContain("48 of 48 selected");
    expect(within(screen.getByRole("dialog")).getByRole("status").textContent).toContain("2 channels did not fit");
  });
});
