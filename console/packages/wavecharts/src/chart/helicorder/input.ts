/** Pointer and keyboard: selecting a window, stepping it, clicking events, the crosshair. */
import { formatInstant } from "../../time";
import type { Helicorder } from "./Helicorder";
import { layout, xyToTime } from "./layout";
import { WheelSteps } from "./scroll";

export function bindInput(c: Helicorder): void {
  c.zr.on("mousemove", (e) => {
    c.hover = { x: e.offsetX, y: e.offsetY };
    const t = xyToTime(c, e.offsetX, e.offsetY);
    c.events.emit("cursor", t === null ? null : { time: t, trackId: c.stream?.sid ?? null, text: formatInstant(t, c.opts.timeZone, false) });
    c.schedule();
  });
  c.zr.on("globalout", () => {
    c.hover = null;
    c.events.emit("cursor", null);
    c.schedule();
  });
  c.zr.on("click", (e) => {
    if ((e.target as unknown as { __event?: string } | undefined)?.__event) return;
    const t = xyToTime(c, e.offsetX, e.offsetY);
    if (t === null) return;
    c.dom.focus({ preventScroll: true });
    // The click lands a tenth into the window, so the event under the cursor and its lead-in are both in view.
    const start = t - c.o.selectionMs * 0.1;
    c.selection = { start, end: start + c.o.selectionMs };
    c.events.emit("select", c.selection);
    c.schedule();
  });
  const key = (ev: KeyboardEvent) => {
    if (ev.target !== c.dom || ev.metaKey || ev.ctrlKey) return;
    if (ev.key === "ArrowLeft") c.stepSelection(-1);
    else if (ev.key === "ArrowRight") c.stepSelection(1);
    else if (ev.key === "ArrowUp") c.scaleAmplitude(1.25);
    else if (ev.key === "ArrowDown") c.scaleAmplitude(0.8);
    else if (ev.key === "r" || ev.key === "R") c.resetAmplitude();
    else if (ev.key === "PageUp") c.scrollRows(-Math.max(1, Math.ceil(c.rows.length / 2)));
    else if (ev.key === "PageDown") c.scrollRows(Math.max(1, Math.ceil(c.rows.length / 2)));
    else if (ev.key === "End") c.goLive();
    else return;
    ev.preventDefault();
  };
  const steps = new WheelSteps();
  const wheel = (ev: WheelEvent) => {
    if (ev.shiftKey || ev.altKey) {
      ev.preventDefault();
      c.scaleAmplitude(Math.exp(-(ev.deltaY || ev.deltaX) * 0.002));
      return;
    }
    // Plain wheel scrolls the drum through time: up is older, down is newer. Already live, scrolling down is left
    // to the page.
    const dy = ev.deltaMode === 1 ? ev.deltaY * 16 : ev.deltaMode === 2 ? ev.deltaY * layout(c).H : ev.deltaY;
    if (!dy || Math.abs(ev.deltaX) > Math.abs(ev.deltaY)) return;
    if (dy > 0 && c.o.end === null) {
      steps.acc = 0;
      return;
    }
    ev.preventDefault();
    c.scrollRows(steps.add(dy));
  };
  c.dom.addEventListener("keydown", key);
  c.dom.addEventListener("wheel", wheel, { passive: false });
  c.unbind = () => {
    c.dom.removeEventListener("keydown", key);
    c.dom.removeEventListener("wheel", wheel);
  };
}
