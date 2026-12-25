/** The catalogue switcher: a button naming the catalogue, opening the choice; Escape closes it and focus returns. */
import { describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { MAIN_FALLBACK, type Catalogue, type CatalogueRights } from "../api/catalogues";
import { CatalogueSwitcher } from "./CatalogueSwitcher";
import type { CurrentCatalogue } from "./useCurrentCatalogue";

const training: Catalogue = { ...MAIN_FALLBACK, id: "training-2026", name: "//events.openkaldera.org/catalogues/training-2026", display_name: "Training 2026", kind: "training" };
const research: Catalogue = { ...MAIN_FALLBACK, id: "lab", name: "//events.openkaldera.org/catalogues/lab", display_name: "Lab", kind: "research" };
const rights: CatalogueRights = { role: "analyst", read: true, pick: true, review: false, manage: false, pending: false };

function setup(catalogue: Catalogue) {
  const setCatalogue = vi.fn();
  const current: CurrentCatalogue = { id: catalogue.id, catalogue, rights, list: [MAIN_FALLBACK, research, training], who: { subject: "u" }, setCatalogue };
  render(
    <MemoryRouter>
      <CatalogueSwitcher current={current} />
    </MemoryRouter>,
  );
  return setCatalogue;
}

// jsdom has no layout, so the popover stays unplaced (visibility: hidden) and has no accessible names: its content is found by text.
const hidden = { hidden: true };
const flush = () => act(() => new Promise((r) => requestAnimationFrame(() => r(null))));

describe("the catalogue switcher", () => {
  it("on main is a plain button naming the official catalogue", () => {
    setup(MAIN_FALLBACK);
    const button = screen.getByRole("button", { name: /^Catalogue: Main \(official\)/ });
    expect(button.textContent).toBe("Main (official)");
    expect(button.className).not.toContain("bg-warn-soft");
  });

  it("elsewhere names the catalogue and its kind, tinted", () => {
    setup(training);
    const button = screen.getByRole("button", { name: "Catalogue: Training 2026 (training). Change catalogue" });
    expect(button.textContent).toBe("Training 2026 · training");
    expect(button.className).toContain("bg-warn-soft");
  });

  it("opens the choice with the current one checked, switches, and closes", async () => {
    const setCatalogue = setup(training);
    fireEvent.click(screen.getByRole("button", { name: /^Catalogue:/ }));
    const group = screen.getByRole("radiogroup", hidden);
    const radios = screen.getAllByRole("radio", hidden);
    expect(radios.map((r) => r.getAttribute("aria-checked"))).toEqual(["false", "false", "true"]);
    expect(group.textContent).toContain("Main (official)");
    expect(screen.getByRole("dialog", hidden).textContent).toContain("Events you pick here stay in this catalogue");
    await flush();
    expect(document.activeElement).toBe(radios[2]);
    fireEvent.keyDown(radios[2], { key: "ArrowDown" });
    expect(document.activeElement).toBe(radios[0]);
    fireEvent.click(screen.getByText("Lab").closest("button")!);
    expect(setCatalogue).toHaveBeenCalledWith("lab");
    expect(screen.queryByRole("dialog", hidden)).toBeNull();
  });

  it("goes back to main from the shortcut", () => {
    const setCatalogue = setup(training);
    fireEvent.click(screen.getByRole("button", { name: /^Catalogue:/ }));
    fireEvent.click(screen.getByText("Back to main"));
    expect(setCatalogue).toHaveBeenCalledWith("main");
  });

  it("closes on Escape and gives focus back to the button", async () => {
    setup(MAIN_FALLBACK);
    const button = screen.getByRole("button", { name: /^Catalogue:/ });
    button.focus();
    fireEvent.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    await flush();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByRole("dialog", hidden)).toBeNull();
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(button);
  });
});
