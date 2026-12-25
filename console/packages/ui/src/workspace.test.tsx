import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { setLocale } from "@openkaldera/i18n";
import { ChartStack, FillHeight, Workspace } from "./workspace";

let large = false;
let resized: (() => void)[] = [];

beforeEach(() => {
  setLocale("en");
  localStorage.clear();
  large = false;
  resized = [];
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: large && query === "(min-width: 1024px)", media: query, addEventListener: () => undefined, removeEventListener: () => undefined }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(cb: () => void) {
        resized.push(cb);
      }
      observe() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Workspace", () => {
  const page = (
    <Workspace title="Spectra" controls={<input aria-label="Station" />} side={{ label: "Settings", storageKey: "t.side", children: <input aria-label="Bin" /> }} bottom={{ label: "Results", storageKey: "t.bottom", children: <p>rows</p> }}>
      <p>plot</p>
    </Workspace>
  );

  it("folds its panes, keeps what was typed in them and remembers the choice", async () => {
    const { unmount } = render(page);
    expect(screen.getByRole("heading", { level: 1, name: "Spectra" })).toBeTruthy();
    const toggle = screen.getByRole("button", { name: "Settings" });
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    await userEvent.type(screen.getByRole("textbox", { name: "Bin" }), "6");
    await userEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("textbox", { name: "Bin" })).toBeNull();
    await userEvent.click(toggle);
    expect(screen.getByRole("textbox", { name: "Bin" })).toHaveProperty("value", "6");
    await userEvent.click(screen.getByRole("button", { name: "Results" }));
    unmount();
    render(page);
    expect(screen.getByRole("button", { name: "Results" }).getAttribute("aria-expanded")).toBe("false");
    expect(screen.getByRole("button", { name: "Settings" }).getAttribute("aria-expanded")).toBe("true");
  });
});

describe("a pane that appears once there is data", () => {
  it("keeps its own default", () => {
    const page = (rows: boolean) => (
      <Workspace title="Map" bottom={rows ? { label: "Events", defaultOpen: false, storageKey: "t.late", children: <p>rows</p> } : undefined}>
        <p>plot</p>
      </Workspace>
    );
    const { rerender } = render(page(false));
    rerender(page(true));
    expect(screen.getByRole("button", { name: "Events" }).getAttribute("aria-expanded")).toBe("false");
  });
});

describe("a pane the page controls", () => {
  it("asks the page to open and close it", async () => {
    const asked: boolean[] = [];
    render(
      <Workspace title="Map" side={{ label: "Relocate", open: false, onOpenChange: (o) => asked.push(o), children: <p>options</p> }}>
        <p>plot</p>
      </Workspace>,
    );
    const toggle = screen.getByRole("button", { name: "Relocate" });
    await userEvent.click(toggle);
    expect(asked).toEqual([true]);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
  });
});

describe("FillHeight", () => {
  it("gives the measured height on a large screen and follows it", () => {
    large = true;
    const h = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(420);
    render(<FillHeight fallback={200}>{(n) => <p>{n} px</p>}</FillHeight>);
    expect(screen.getByText("420 px")).toBeTruthy();
    h.mockReturnValue(300);
    act(() => resized.forEach((cb) => cb()));
    expect(screen.getByText("300 px")).toBeTruthy();
  });

  it("gives the fallback on a small screen, where the content sets the height", () => {
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(420);
    render(<FillHeight fallback={200}>{(n) => <p>{n} px</p>}</FillHeight>);
    expect(screen.getByText("200 px")).toBeTruthy();
  });
});

describe("ChartStack", () => {
  function Stack({ ids }: { ids: string[] }) {
    const [one, setOne] = useState<string | null>(null);
    return <ChartStack charts={ids.map((id) => ({ id, title: id, render: () => <p>{id} drawn</p> }))} enlarged={one} onEnlarge={setOne} />;
  }

  it("enlarges one chart and shows them all again", async () => {
    render(<Stack ids={["RSAM", "FI"]} />);
    await userEvent.click(within(screen.getByRole("region", { name: "FI" })).getByRole("button", { name: "Enlarge FI" }));
    expect(screen.queryByText("RSAM drawn")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Show all charts" }));
    expect(screen.getByText("RSAM drawn")).toBeTruthy();
  });

  it("offers no enlarging for a single chart", () => {
    render(<Stack ids={["RSAM"]} />);
    expect(screen.queryByRole("button", { name: /Enlarge/ })).toBeNull();
  });
});
