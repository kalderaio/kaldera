import { describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import type { AppSummary } from "@openkaldera/app-sdk";
import { ServicesMenu } from "./ServicesMenu";
import { searchApps } from "./search";
import { pushRecent, toggleFavorite } from "./preferences";

const s = (id: string, name: string, category: AppSummary["category"], extra: Partial<AppSummary> = {}): AppSummary => ({
  id,
  name,
  description: `${name} description`,
  category,
  layer: category,
  version: "1.0.0",
  basePath: `/${id}`,
  kind: "builtin",
  permissions: [],
  keywords: [],
  ...extra,
});

const APPS = [
  s("stations", "Stations", "acquisition", { keywords: ["agents"] }),
  s("network", "Network & sites", "field-infrastructure"),
  s("data", "Data explorer", "streams"),
  s("services", "Service health", "data-services", { description: "ingest and projector health" }),
];

describe("searchApps", () => {
  it("ranks name prefix, then word, then keyword, category and description matches", () => {
    expect(searchApps(APPS, "stat").map((a) => a.id)).toEqual(["stations"]);
    expect(searchApps(APPS, "st")[0]!.id).toBe("stations"); // the name match outranks category and description matches
    expect(searchApps(APPS, "sites").map((a) => a.id)).toEqual(["network"]);
    expect(searchApps(APPS, "agents").map((a) => a.id)).toEqual(["stations"]);
    expect(searchApps(APPS, "acquisition").map((a) => a.id)).toEqual(["stations"]);
    expect(searchApps(APPS, "projector").map((a) => a.id)).toEqual(["services"]);
    expect(searchApps(APPS, "  ")).toEqual([]);
  });
});

describe("preferences", () => {
  it("keeps recents unique, newest first, bounded", () => {
    expect(pushRecent(["a", "b", "c"], "b", 3)).toEqual(["b", "a", "c"]);
    expect(pushRecent(["a", "b", "c"], "d", 3)).toEqual(["d", "a", "b"]);
  });
  it("toggles favourites", () => {
    expect(toggleFavorite(["a"], "b")).toEqual(["a", "b"]);
    expect(toggleFavorite(["a", "b"], "a")).toEqual(["b"]);
  });
});

describe("ServicesMenu", () => {
  const renderMenu = (props: Partial<Parameters<typeof ServicesMenu>[0]> = {}) =>
    render(
      <MemoryRouter>
        <ServicesMenu open onClose={() => {}} apps={APPS} favorites={[]} onToggleFavorite={() => {}} recents={[]} {...props} />
      </MemoryRouter>,
    );

  it("lists only the layers that have apps, in layer order", () => {
    renderMenu();
    const tabs = screen.getByRole("tablist", { name: "Service categories" });
    const labels = [...tabs.querySelectorAll("[role=tab]")].map((b) => b.textContent);
    expect(labels).toEqual(["Recently visited", "Favourites", "Field infrastructureL1", "AcquisitionL3", "StreamsL4", "Data servicesL5"]);
  });

  it("shows a category's apps, and search results across categories", async () => {
    const user = userEvent.setup();
    renderMenu();
    await user.click(screen.getByRole("tab", { name: /Acquisition/ }));
    expect(screen.getByRole("link", { name: /Stations/ }).getAttribute("href")).toBe("/stations");
    await user.type(screen.getByRole("searchbox", { name: "Search services" }), "health");
    expect(screen.getByText('Results for "health"')).toBeTruthy();
    expect(screen.getByRole("link", { name: /Service health/ })).toBeTruthy();
    expect(screen.queryByRole("link", { name: /Stations/ })).toBeNull();
    expect(screen.getByRole("status").textContent).toBe("1 service");
  });

  it("shows recents and toggles favourites", async () => {
    const user = userEvent.setup();
    const onToggle = vi.fn();
    renderMenu({ recents: ["data"], favorites: ["network"], onToggleFavorite: onToggle });
    expect(screen.getByRole("link", { name: /Data explorer/ })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Add Data explorer to favourites" }));
    expect(onToggle).toHaveBeenCalledWith("data");
    await user.click(screen.getByRole("tab", { name: /^Favourites$/ }));
    expect(screen.getByRole("button", { name: "Remove Network & sites from favourites" }).getAttribute("aria-pressed")).toBe("true");
  });
});

describe("ServicesMenu keyboard", () => {
  const renderMenu = (onClose = vi.fn()) =>
    render(
      <MemoryRouter>
        <ServicesMenu open onClose={onClose} apps={APPS} favorites={[]} onToggleFavorite={() => {}} recents={[]} />
      </MemoryRouter>,
    );

  it("moves between sections with the arrow keys, Home and End (one tab stop, roving focus)", async () => {
    const user = userEvent.setup();
    renderMenu();
    const first = screen.getByRole("tab", { name: "Recently visited" });
    expect(first.getAttribute("tabindex")).toBe("0");
    expect(screen.getByRole("tab", { name: "Favourites" }).getAttribute("tabindex")).toBe("-1");
    // Opening the menu focuses the search field on the next frame; let that land before moving focus.
    await waitFor(() => expect(document.activeElement?.tagName).toBe("INPUT"));
    first.focus();
    await user.keyboard("{ArrowDown}");
    await waitFor(() => {
      expect(screen.getByRole("tab", { name: "Favourites" }).getAttribute("aria-selected")).toBe("true");
      expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Favourites" }));
    });
    await user.keyboard("{End}");
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByRole("tab", { name: /Data services/ }));
    });
    await user.keyboard("{Home}");
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Recently visited" }));
    });
    await user.keyboard("{ArrowUp}");
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByRole("tab", { name: /Data services/ }));
    });
  });

  it("focuses the search field on open and closes with Escape", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    renderMenu(onClose);
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByRole("searchbox", { name: "Search services" }));
    });
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalled();
  });
});
