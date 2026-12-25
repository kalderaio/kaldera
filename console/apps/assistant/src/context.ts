import { formatNumber, type AssistantPageContext, type AssistantPanelProps } from "@openkaldera/app-sdk";
import type { PageContext } from "./contract_gen";

/** What is sent with a question: the page's app and route and what it published, without the chip's names. */
export function toPageContext(page: AssistantPanelProps["page"], ctx: AssistantPageContext | null): PageContext | undefined {
  if (!page) return undefined;
  const { display: _, ...rest } = ctx ?? {};
  const out: PageContext = { app: page.app, route: page.route, ...rest };
  if (out.channels) out.channels = out.channels.slice(0, 24);
  if (out.stations) out.stations = out.stations.slice(0, 24);
  return out;
}

const hz = (v: number) => formatNumber(v, { maximumFractionDigits: 2 });

export function filterLabel(f: AssistantPageContext["filter"]): string | null {
  if (!f) return null;
  if (f.kind === "bandpass" && f.low_hz !== undefined && f.high_hz !== undefined) return `${hz(f.low_hz)}–${hz(f.high_hz)} Hz`;
  if (f.kind === "highpass" && f.low_hz !== undefined) return `> ${hz(f.low_hz)} Hz`;
  if (f.kind === "lowpass" && f.high_hz !== undefined) return `< ${hz(f.high_hz)} Hz`;
  return null;
}

/** The chip's parts: app · volcano · event · stations · channels · filter, each only when the page shares it. */
export function chipParts(
  appName: string,
  ctx: AssistantPageContext | null,
  words: { event: (v: string) => string; channels: (n: number) => string; stations: (n: number) => string; window: string },
): string[] {
  const parts = [appName];
  if (!ctx) return parts;
  const volcano = ctx.display?.volcano ?? ctx.volcano;
  if (volcano) parts.push(volcano);
  if (ctx.event) parts.push(words.event(ctx.display?.event ?? ctx.event));
  else if (ctx.selection) parts.push(words.window);
  if (ctx.stations?.length) parts.push(words.stations(ctx.stations.length));
  if (ctx.channels?.length) parts.push(words.channels(ctx.channels.length));
  const f = filterLabel(ctx.filter);
  if (f) parts.push(f);
  return parts;
}
