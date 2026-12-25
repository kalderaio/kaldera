import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Card, CardHeader } from "../primitives";
import { CAPTURE_EVENT, captureSvg, figureName, gradientOf, holdsFigure, inLightColours, paintOf } from "./capture";
import { FigureButton } from "./FigureButton";

const rect = (x: number, y: number, w: number, h: number) => ({ x, y, left: x, top: y, width: w, height: h, right: x + w, bottom: y + h, toJSON: () => ({}) }) as DOMRect;

afterEach(() => {
  vi.restoreAllMocks();
  document.documentElement.classList.remove("dark");
  localStorage.clear();
});

describe("colours and names", () => {
  it("reads CSS colours as hex and opacity", () => {
    expect(paintOf("rgb(11, 92, 173)")).toEqual({ hex: "#0b5cad", alpha: 1 });
    expect(paintOf("rgba(255, 0, 0, 0.25)")).toEqual({ hex: "#ff0000", alpha: 0.25 });
    expect(paintOf("rgb(0 128 0 / 50%)")).toEqual({ hex: "#008000", alpha: 0.5 });
    expect(paintOf("rgba(0, 0, 0, 0)")).toBeNull();
    expect(paintOf("none")).toBeNull();
  });

  it("reads a colour scale's gradient", () => {
    expect(gradientOf("linear-gradient(to right, rgb(0, 0, 0) 0%, rgb(255, 255, 255) 100%)")).toEqual({
      horizontal: true,
      reverse: false,
      stops: [{ at: 0, css: "rgb(0, 0, 0)" }, { at: 1, css: "rgb(255, 255, 255)" }],
    });
    expect(gradientOf("linear-gradient(rgb(0, 0, 0), rgb(9, 9, 9), rgb(255, 255, 255))")!.stops.map((s) => s.at)).toEqual([0, 0.5, 1]);
    expect(gradientOf("linear-gradient(45deg, red, blue)")).toBeNull();
    expect(gradientOf("none")).toBeNull();
  });

  it("names files by title and UTC time", () => {
    const at = new Date("2026-12-25T09:30:12Z");
    expect(figureName("RSAM & events: ST01", at)).toBe("rsam-events-st01-20261225T0930Z");
    expect(figureName("…", at)).toBe("figure-20261225T0930Z");
  });
});

describe("captureSvg", () => {
  it("keeps text and drawings, and leaves controls out", () => {
    Range.prototype.getBoundingClientRect = () => rect(10, 10, 80, 16);
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(rect(0, 0, 400, 200));
    render(
      <section data-testid="panel" style={{ backgroundColor: "rgb(255, 255, 255)" }}>
        <h2>Daily flux</h2>
        <div data-figure-actions><button type="button">Enlarge</button><span>Legend A</span></div>
        <button type="button">Show table</button>
        <button type="button" aria-pressed="true"><i aria-hidden="true" />Series B</button>
        <div role="slider" aria-valuenow={0}>–</div>
        <span data-figure-skip>Menu</span>
        <svg role="slider" aria-valuenow={0} width={400} height={150} className="chart"><title>Hover</title><path d="M0 0L9 9" style={{ stroke: "rgb(1, 2, 3)" }} /></svg>
      </section>,
    );
    const f = captureSvg(screen.getByTestId("panel"), "Gas · 2026-12-25 09:30 UTC");
    expect([f.width, f.height]).toEqual([420, 234]);
    const doc = new DOMParser().parseFromString(f.text, "image/svg+xml");
    expect(doc.querySelector("parsererror")).toBeNull();
    const words = [...doc.querySelectorAll("text")].map((x) => x.textContent);
    expect(words).toEqual(["Daily flux", "Legend A", "Series B", "Gas · 2026-12-25 09:30 UTC"]);
    const path = doc.querySelector("path")!;
    expect(path.getAttribute("stroke")).toBe("#010203");
    expect(path.hasAttribute("style")).toBe(false);
    expect(doc.querySelector("title")).toBeNull();
  });

  it("asks a canvas to draw before reading it", () => {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(rect(0, 0, 200, 100));
    const seen: string[] = [];
    const { container } = render(<canvas width={200} height={100} />);
    const c = container.querySelector("canvas")!;
    c.addEventListener(CAPTURE_EVENT, () => seen.push("draw"));
    c.toDataURL = () => (seen.push("read"), "data:image/png;base64,AAAA");
    expect(captureSvg(container).text).toContain("data:image/png;base64,AAAA");
    expect(seen).toEqual(["draw", "read"]);
  });

  it("uses light colours for the time of the work only, also when it fails", async () => {
    const html = document.documentElement;
    html.classList.add("dark");
    expect(await inLightColours(() => html.classList.contains("dark"))).toBe(false);
    expect(html.classList.contains("dark")).toBe(true);
    await expect(inLightColours(() => Promise.reject(new Error("no")))).rejects.toThrow("no");
    expect(html.classList.contains("dark")).toBe(true);
  });
});

describe("FigureButton", () => {
  const big = () => vi.spyOn(SVGElement.prototype, "getBoundingClientRect").mockReturnValue(rect(0, 0, 400, 150));

  it("shows on a card once it holds a chart, and not on one with only icons", async () => {
    const { rerender } = render(<Card><CardHeader title="Flux" /><p>Loading</p></Card>);
    await act(() => new Promise((ok) => setTimeout(ok, 250)));
    expect(screen.queryByRole("button")).toBeNull();
    big();
    rerender(<Card><CardHeader title="Flux" /><svg /></Card>);
    expect(await screen.findByRole("button", { name: "Copy or save Flux" })).toBeTruthy();
  });

  it("leaves a chart that has its own button to that button", () => {
    big();
    const { container } = render(<div><div data-figure-root=""><svg /></div></div>);
    expect(holdsFigure(container)).toBe(false);
    expect(holdsFigure(container.querySelector("[data-figure-root]")!)).toBe(true);
  });

  it("opens a menu for the keyboard and gives the focus back", async () => {
    render(<section><FigureButton always title="Flux" /></section>);
    const b = screen.getByRole("button", { name: "Copy or save Flux" });
    fireEvent.click(b);
    const items = screen.getAllByRole("menuitem");
    expect(document.activeElement).toBe(items[0]);
    fireEvent.keyDown(items[0]!, { key: "ArrowUp" });
    const light = screen.getByRole("menuitemcheckbox", { name: "Light colours" });
    expect(document.activeElement).toBe(light);
    expect(light.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(light);
    expect(light.getAttribute("aria-checked")).toBe("false");
    fireEvent.keyDown(light, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(b);
  });

  it("offers copying only where the browser allows it, and says when an image fails", async () => {
    render(<section><FigureButton always title="Flux" /></section>);
    fireEvent.click(screen.getByRole("button", { name: "Copy or save Flux" }));
    expect(screen.queryByRole("menuitem", { name: "Copy as image" })).toBeNull();
    URL.createObjectURL = () => {
      throw new Error("blocked");
    };
    fireEvent.click(screen.getByRole("menuitem", { name: /SVG/ }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toContain("could not be made"));
  });
});
