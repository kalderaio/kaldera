/** The seismogram toolbar: secondary actions are icon buttons named by their label, with the shortcut in the tooltip. */
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import type { Seismogram, WaveClient } from "@openkaldera/wavecharts";
import { DEFAULT_SETTINGS } from "../shared/util";
import { SeismogramPane } from "./SeismogramPane";

vi.mock("@openkaldera/wavecharts", () => ({ SeismogramView: () => <div /> }));

function show(seis: Partial<Seismogram>) {
  render(
    <SeismogramPane
      client={{} as WaveClient}
      timeZone="UTC"
      seis={seis as Seismogram}
      onReady={() => {}}
      trackCount={3}
      settings={DEFAULT_SETTINGS}
      setSettings={() => {}}
      filterOptions={[{ value: "", label: "None" }]}
      mode="pan"
      spec={false}
      setSpec={() => {}}
      showTrace
      setShowTrace={() => {}}
      hasSelection
      loading={false}
      onChannels={() => {}}
      rotation={{ on: false, pairs: 0, missing: [], basis: "origin", toggle: () => {} }}
      form={null}
      reopenForm={null}
    />,
  );
}

describe("seismogram toolbar", () => {
  it("names icon buttons by their action and shows the shortcut in the tooltip", () => {
    const fit = vi.fn();
    show({ fit });
    const button = screen.getByRole("button", { name: "Fit window" });
    expect(button.getAttribute("title")).toBe("Fit window (F)");
    fireEvent.click(button);
    expect(fit).toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Reset amplitude" }).getAttribute("title")).toBe("Reset amplitude (R)");
  });

  it("shows the modes as icons named by their mode, the zoom box with its key", () => {
    const setMode = vi.fn();
    show({ setMode });
    const zoom = screen.getByRole("radio", { name: "Zoom box" });
    expect(zoom.getAttribute("title")).toBe("Zoom box (Z)");
    expect(zoom.textContent).toBe("");
    fireEvent.click(zoom);
    expect(setMode).toHaveBeenCalledWith("zoom");
    expect(screen.getByRole("radio", { name: "Pan" }).getAttribute("aria-checked")).toBe("true");
  });
});
