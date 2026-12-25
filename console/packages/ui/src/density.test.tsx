import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { Info } from "lucide-react";
import { AppLayout } from "./layout";
import { useState } from "react";
import { buttonClass, fieldClassXs, IconButton, linkButtonClass, PanelSection, SegmentedControl } from "./primitives";
import { Checkbox } from "./forms";

const css = readFileSync(join(__dirname, "styles.css"), "utf8");

function block(selector: string): string {
  const start = css.indexOf(`${selector} {`);
  expect(start).toBeGreaterThanOrEqual(0);
  return css.slice(start, css.indexOf("}", start));
}

function px(decls: string, name: string): number {
  const m = new RegExp(`${name}:\\s*([\\d.]+)rem`).exec(decls);
  expect(m, name).not.toBeNull();
  return Number(m![1]) * 16;
}

describe("compact density", () => {
  const compact = block('[data-density="compact"]');

  it("keeps controls, icon buttons, panel headers and rows at least 24 px", () => {
    for (const v of ["--d-control", "--d-button", "--d-icon", "--d-header"]) expect(px(compact, v)).toBeGreaterThanOrEqual(24);
    expect(px(compact, "--d-control")).toBe(28);
    expect(px(compact, "--d-header")).toBe(28);
    expect(px(compact, "--d-icon")).toBe(24);
    expect(px(compact, "--d-leading") + 2 * px(compact, "--d-cell-y")).toBe(24);
    expect(px(compact, "--d-pad")).toBe(8);
    expect(px(compact, "--d-gap-s")).toBe(4);
  });

  it("changes no text size, colour or focus ring", () => {
    expect(compact).not.toMatch(/font-size|--c-|outline/);
  });

  it("sizes buttons from the variables, with xs at 28 px and its icon form at 24 px", () => {
    expect(buttonClass("secondary", "xs")).toContain("h-7");
    expect(buttonClass("ghost", "xs", true)).toContain("size-6");
    expect(buttonClass("ghost", "sm", true)).toContain("size-[var(--d-icon)]");
    expect(buttonClass("secondary", "sm")).toContain("h-[var(--d-control)]");
    expect(buttonClass("secondary", "lg")).toContain("h-11");
  });

  it("still lifts controls to 44 px on coarse pointers and small screens", () => {
    const at = css.indexOf("@media (max-width: 640px), (pointer: coarse)");
    expect(at).toBeGreaterThan(css.indexOf('[data-density="compact"] {'));
    const rule = css.slice(at, css.indexOf("@media", at + 10));
    expect(rule).toMatch(/button:not\(\[data-compact\]\)[^{]*\{\s*min-height: 44px/);
    expect(rule).toMatch(/min-width: 44px/);
    expect(rule).not.toContain("data-density");
  });
});

describe("AppLayout density", () => {
  it("marks the page root compact only when asked", () => {
    const { rerender } = render(
      <MemoryRouter>
        <AppLayout topNavigation={null} density="compact">
          <p>page</p>
        </AppLayout>
      </MemoryRouter>,
    );
    expect(screen.getByText("page").closest("[data-density]")?.getAttribute("data-density")).toBe("compact");
    rerender(
      <MemoryRouter>
        <AppLayout topNavigation={null}>
          <p>page</p>
        </AppLayout>
      </MemoryRouter>,
    );
    expect(screen.getByText("page").closest("[data-density]")).toBeNull();
  });
});

describe("PanelSection", () => {
  afterEach(() => localStorage.clear());

  it("folds with aria-expanded, shows its summary while folded and remembers the fold", async () => {
    const view = (
      <PanelSection title="Stations" summary="10 stations" storageKey="test.stations" actions={<IconButton label="Info" icon={Info} />}>
        <p>body</p>
      </PanelSection>
    );
    const { unmount } = render(view);
    const toggle = screen.getByRole("button", { name: "Stations" });
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("body").closest("[hidden]")).toBeNull();
    await userEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.getByText("body").closest("[hidden]")).not.toBeNull();
    expect(screen.getByText("10 stations")).toBeTruthy();
    unmount();
    render(view);
    expect(screen.getByRole("button", { name: /Stations/ }).getAttribute("aria-expanded")).toBe("false");
  });

  it("keeps its summary while open when asked", () => {
    render(
      <PanelSection title="FI" summary="mean 0.4" keepSummary>
        <p>body</p>
      </PanelSection>,
    );
    expect(screen.getByRole("button", { name: /FI/ }).getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("mean 0.4")).toBeTruthy();
  });
});

describe("SegmentedControl", () => {
  function Harness() {
    const [v, setV] = useState<"a" | "b" | "c">("a");
    return (
      <SegmentedControl
        label="Bin"
        value={v}
        onChange={setV}
        options={[
          { value: "a", label: "Day" },
          { value: "b", label: "Week", disabled: true },
          { value: "c", label: "Month" },
        ]}
      />
    );
  }

  it("is a radio group with one tab stop; arrows skip disabled options and choose", async () => {
    render(<Harness />);
    expect(screen.getByRole("radiogroup", { name: "Bin" })).toBeTruthy();
    const day = screen.getByRole("radio", { name: "Day" });
    expect(day.getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("radio", { name: "Month" }).tabIndex).toBe(-1);
    day.focus();
    await userEvent.keyboard("{ArrowRight}");
    const month = screen.getByRole("radio", { name: "Month" });
    expect(month.getAttribute("aria-checked")).toBe("true");
    expect(document.activeElement).toBe(month);
    expect(month.tabIndex).toBe(0);
    await userEvent.keyboard("{Home}");
    expect(screen.getByRole("radio", { name: "Day" }).getAttribute("aria-checked")).toBe("true");
  });

  it("follows the control height, with xs at 28 px", () => {
    render(<SegmentedControl label="Mode" value="x" onChange={() => {}} options={[{ value: "x", label: "X" }]} size="xs" />);
    expect(screen.getByRole("radio", { name: "X" }).className).toContain("h-6");
  });
});

describe("dock-sized controls", () => {
  it("has a text-xs field, a compact checkbox and link buttons at the button height", () => {
    expect(fieldClassXs).toContain("text-xs");
    expect(fieldClassXs).not.toContain("text-sm");
    render(
      <Checkbox size="xs" checked onChange={() => {}}>
        Spectrogram
      </Checkbox>,
    );
    expect(screen.getByText("Spectrogram").className).toContain("text-xs");
    expect(linkButtonClass("link")).toContain("h-[var(--d-button)]");
    expect(linkButtonClass("primary")).toContain("h-[var(--d-button)]");
  });

  it("puts an icon button's shortcut in its tooltip", () => {
    render(<IconButton label="Fit window" shortcut="F" icon={Info} />);
    expect(screen.getByRole("button", { name: "Fit window" }).getAttribute("title")).toBe("Fit window (F)");
  });
});
