/**
 * A time axis drawn with pooled ticks and labels: grid lines through the plot and labels above it, aligned to the
 * step in the chart's time zone.
 */
import { Group, Line, Text } from "zrender";
import { tickLabel, tickStep, timeTicks } from "../time";
import { Pool } from "./pool";
import type { ChartTheme } from "./theme";

export class TimeAxis {
  readonly group = new Group();
  private grid: Pool<Line>;
  private labels: Pool<Text>;

  constructor(gridParent: Group) {
    this.grid = new Pool(gridParent, () => new Line({ silent: true, z: 0, style: { lineWidth: 1 } }));
    this.labels = new Pool(this.group, () => new Text({ silent: true, z: 5 }));
  }

  /**
   * Draws ticks for [t0, t1] over the plot (x from left to left + width) with labels on a baseline at labelY;
   * grid lines run from top to bottom. Returns the step used.
   */
  update(o: { t0: number; t1: number; left: number; width: number; top: number; bottom: number; labelY: number; timeZone: string; theme: ChartTheme; labelAlign?: "center" | "left"; offsetLabels?: (t: number, step: number) => string }): number {
    const { t0, t1, left, width, theme } = o;
    const step = tickStep(t1 - t0, width, o.offsetLabels ? 70 : 90);
    const ticks = timeTicks(t0, t1, step, o.timeZone);
    this.grid.begin();
    this.labels.begin();
    const xOf = (t: number) => left + ((t - t0) / (t1 - t0)) * width;
    for (const t of ticks) {
      const x = Math.round(xOf(t)) + 0.5;
      const g = this.grid.take();
      g.setShape({ x1: x, y1: o.top, x2: x, y2: o.bottom });
      g.setStyle({ stroke: theme.line });
      const l = this.labels.take();
      l.attr({ x, y: o.labelY });
      l.setStyle({
        text: o.offsetLabels ? o.offsetLabels(t, step) : tickLabel(t, step, o.timeZone),
        fill: theme.muted,
        font: `500 12px ${theme.font}`,
        align: "center",
        verticalAlign: "bottom",
      });
    }
    this.grid.end();
    this.labels.end();
    return step;
  }
}
