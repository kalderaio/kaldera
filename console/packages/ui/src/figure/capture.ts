/**
 * Turns a panel of the page into a standalone SVG: its text as text, its SVG charts as shapes and its canvases as
 * pictures, with the colours they have now. Nothing is fetched and no page font is needed, so it works on a closed
 * network and in any program that opens SVG.
 */

const NS = "http://www.w3.org/2000/svg";

/** Sent to each canvas just before it is read, so a WebGL view can draw its frame in the same task. */
export const CAPTURE_EVENT = "kal:capture";

type Paint = { hex: string; alpha: number };
const paints = new Map<string, Paint | null>();
let pixel: CanvasRenderingContext2D | null | undefined;

/** A CSS colour as #rrggbb and its opacity: programs other than browsers do not read oklch() or color(). Null for none. */
export function paintOf(css: string): Paint | null {
  if (!css || css === "none" || css === "transparent" || css === "rgba(0, 0, 0, 0)") return null;
  const hit = paints.get(css);
  if (hit !== undefined) return hit;
  const out = parsePaint(css);
  if (paints.size > 500) paints.clear();
  paints.set(css, out);
  return out;
}

function parsePaint(css: string): Paint | null {
  const hex = (r: number, g: number, b: number) => `#${[r, g, b].map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")}`;
  const m = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)(?:[\s,/]+([\d.]+)(%?))?\s*\)$/.exec(css);
  if (m) {
    const alpha = m[4] === undefined ? 1 : Number(m[4]) / (m[5] ? 100 : 1);
    return alpha > 0 ? { hex: hex(Number(m[1]), Number(m[2]), Number(m[3])), alpha } : null;
  }
  if (/^#[0-9a-f]{6}$/i.test(css)) return { hex: css.toLowerCase(), alpha: 1 };
  if (pixel === undefined) {
    const c = document.createElement("canvas");
    c.width = c.height = 1;
    pixel = c.getContext("2d", { willReadFrequently: true });
  }
  if (!pixel) return null;
  pixel.clearRect(0, 0, 1, 1);
  pixel.fillStyle = "#000";
  pixel.fillStyle = css;
  pixel.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = pixel.getImageData(0, 0, 1, 1).data;
  return a ? { hex: hex(r!, g!, b!), alpha: a / 255 } : null;
}

/** The stops of a horizontal or vertical linear-gradient(), as colour scales are drawn; null for anything else. */
export function gradientOf(css: string): { horizontal: boolean; reverse: boolean; stops: { at: number; css: string }[] } | null {
  const m = /^linear-gradient\((.*)\)$/s.exec(css.trim());
  if (!m) return null;
  const parts: string[] = [];
  let depth = 0;
  let from = 0;
  const body = m[1]!;
  for (let i = 0; i <= body.length; i++) {
    const c = body[i];
    if (c === "(") depth++;
    else if (c === ")") depth--;
    else if ((c === "," && depth === 0) || c === undefined) {
      parts.push(body.slice(from, i).trim());
      from = i + 1;
    }
  }
  const way: Record<string, [boolean, boolean]> = { "to right": [true, false], "90deg": [true, false], "to left": [true, true], "270deg": [true, true], "to bottom": [false, false], "180deg": [false, false], "to top": [false, true], "0deg": [false, true] };
  const dir = way[parts[0] ?? ""];
  if (!dir && /^(to |-?[\d.]+(deg|turn|rad))/.test(parts[0] ?? "")) return null;
  const list = dir ? parts.slice(1) : parts;
  if (list.length < 2) return null;
  const stops = list.map((s, i) => {
    const at = /\s(-?[\d.]+)%$/.exec(s);
    return { at: at ? Number(at[1]) / 100 : i / (list.length - 1), css: at ? s.slice(0, at.index).trim() : s };
  });
  return { horizontal: dir?.[0] ?? false, reverse: dir?.[1] ?? false, stops };
}

const COPIED = ["stroke-width", "stroke-dasharray", "stroke-dashoffset", "stroke-linecap", "stroke-linejoin", "font-size", "font-weight", "font-style", "opacity", "text-anchor", "dominant-baseline", "letter-spacing", "paint-order", "visibility", "display", "overflow", "mix-blend-mode"];
const FONT = "Inter, 'Helvetica Neue', Arial, sans-serif";
const MONO = "ui-monospace, Menlo, Consolas, monospace";
const fontOf = (cs: CSSStyleDeclaration) => (/mono|menlo|consolas/i.test(cs.fontFamily) ? MONO : FONT);

/** A copy of an svg element that needs no stylesheet: every shape carries the paint it has on the page. */
export function standaloneSvg(svg: SVGSVGElement): SVGSVGElement {
  const copy = svg.cloneNode(true) as SVGSVGElement;
  const src = [svg, ...svg.querySelectorAll("*")];
  const dst = [copy, ...copy.querySelectorAll("*")];
  src.forEach((el, i) => {
    const out = dst[i]!;
    const cs = getComputedStyle(el);
    for (const p of COPIED) {
      const v = cs.getPropertyValue(p);
      if (v && v !== "normal" && v !== "auto") out.setAttribute(p, v);
    }
    for (const p of ["fill", "stroke", "stop-color"]) {
      const v = cs.getPropertyValue(p);
      if (!v || v.startsWith("url(") || (p === "stop-color" && el.tagName !== "stop")) continue;
      const c = paintOf(v);
      out.setAttribute(p, c?.hex ?? "none");
      const o = `${p === "stop-color" ? "stop" : p}-opacity`;
      const alpha = Number(cs.getPropertyValue(o) || 1) * (c?.alpha ?? 1);
      if (alpha < 1) out.setAttribute(o, String(Number(alpha.toFixed(3))));
    }
    if (cs.transform && cs.transform !== "none" && !el.hasAttribute("transform") && el !== svg) out.setAttribute("transform", cs.transform);
    if (el.tagName === "text" || el.tagName === "tspan") out.setAttribute("font-family", fontOf(cs));
    for (const a of ["class", "style", "tabindex"]) out.removeAttribute(a);
  });
  for (const t of copy.querySelectorAll("title, desc, foreignObject")) t.remove();
  return copy;
}

const round = (v: number) => Number(v.toFixed(2));

function add(parent: Element, name: string, attrs: Record<string, string | number | undefined>): Element {
  const el = document.createElementNS(NS, name);
  for (const [k, v] of Object.entries(attrs)) if (v !== undefined) el.setAttribute(k, typeof v === "number" ? String(round(v)) : v);
  parent.appendChild(el);
  return el;
}

/** A button that is part of the drawing (a legend entry with its colour, a row with its bar), not an action with an icon or words. */
const drawn = (el: Element) => [...el.querySelectorAll("[aria-hidden], svg, canvas")].some((x) => !x.matches(".lucide, .lucide *"));

/** Controls are for the screen, not the figure: the menu itself, and the buttons and fields among a panel's actions. */
function left(el: Element): boolean {
  if (el.closest("[data-figure-skip]") || el.matches("[role=toolbar], select, input")) return true;
  if (el.matches("[role=slider]:not(svg, canvas)") && !el.querySelector("svg, canvas")) return true; // a readout of the pointed value
  if (el.matches("button") && !drawn(el)) return true;
  if (el.matches("[role=group]") && el.querySelector("select, input, [role=switch], [role=checkbox]")) return true;
  return el.matches("button, select, input, label, [role=group], [role=radiogroup], [role=menu], [role=tooltip]") && el.closest("[data-figure-actions]") !== null;
}

type Box = { x: number; y: number; w: number; h: number };

class Drawing {
  readonly svg = document.createElementNS(NS, "svg");
  private readonly defs = add(this.svg, "defs", {});
  private ids = 0;

  constructor(private readonly origin: { left: number; top: number }) {}

  private box(r: DOMRect): Box {
    return { x: r.left - this.origin.left, y: r.top - this.origin.top, w: r.width, h: r.height };
  }

  walk(el: Element, into: Element): void {
    if (left(el)) return;
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden" || cs.opacity === "0") return;
    const b = this.box(el.getBoundingClientRect());
    if (cs.display !== "contents" && cs.position === "absolute" && b.w <= 1 && b.h <= 1) return; // for screen readers only
    if (Number(cs.opacity) < 1) into = add(into, "g", { opacity: cs.opacity });
    if (el instanceof SVGSVGElement) {
      this.nested(el, b, into);
      return;
    }
    this.background(cs, b, into);
    if (el instanceof HTMLCanvasElement || el instanceof HTMLImageElement) {
      this.picture(el, b, into);
      return;
    }
    const clips = /hidden|auto|scroll|clip/.test(cs.overflowX + cs.overflowY) && (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1);
    if (clips) {
      const id = `clip-${this.ids++}`;
      add(add(this.defs, "clipPath", { id }), "rect", { x: b.x, y: b.y, width: b.w, height: b.h });
      into = add(into, "g", { "clip-path": `url(#${id})` });
    }
    for (const n of el.childNodes) {
      if (n instanceof Element) this.walk(n, into);
      else if (n.nodeType === Node.TEXT_NODE && n.nodeValue?.trim()) this.text(n as Text, cs, into);
    }
  }

  private nested(el: SVGSVGElement, b: Box, into: Element): void {
    if (b.w <= 0 || b.h <= 0) return;
    const copy = standaloneSvg(el);
    if (!copy.hasAttribute("viewBox")) copy.setAttribute("viewBox", `0 0 ${round(b.w)} ${round(b.h)}`);
    for (const [k, v] of Object.entries({ x: b.x, y: b.y, width: b.w, height: b.h })) copy.setAttribute(k, String(round(v)));
    into.appendChild(copy);
  }

  private background(cs: CSSStyleDeclaration, b: Box, into: Element): void {
    const rx = Math.min(parseFloat(cs.borderTopLeftRadius) || 0, b.w / 2, b.h / 2) || undefined;
    const fill = paintOf(cs.backgroundColor);
    if (fill) add(into, "rect", { x: b.x, y: b.y, width: b.w, height: b.h, rx, fill: fill.hex, "fill-opacity": fill.alpha < 1 ? fill.alpha : undefined });
    const g = gradientOf(cs.backgroundImage);
    if (g) {
      const id = `scale-${this.ids++}`;
      const [a, z] = g.reverse ? ["1", "0"] : ["0", "1"];
      const def = add(this.defs, "linearGradient", g.horizontal ? { id, x1: a, x2: z, y1: "0", y2: "0" } : { id, x1: "0", x2: "0", y1: a, y2: z });
      for (const s of g.stops) {
        const c = paintOf(s.css);
        add(def, "stop", { offset: s.at, "stop-color": c?.hex ?? "#ffffff", "stop-opacity": c?.alpha ?? 0 });
      }
      add(into, "rect", { x: b.x, y: b.y, width: b.w, height: b.h, rx, fill: `url(#${id})` });
    }
    const sides = [
      [cs.borderTopWidth, cs.borderTopStyle, cs.borderTopColor, b.x, b.y, b.x + b.w, b.y],
      [cs.borderRightWidth, cs.borderRightStyle, cs.borderRightColor, b.x + b.w, b.y, b.x + b.w, b.y + b.h],
      [cs.borderBottomWidth, cs.borderBottomStyle, cs.borderBottomColor, b.x, b.y + b.h, b.x + b.w, b.y + b.h],
      [cs.borderLeftWidth, cs.borderLeftStyle, cs.borderLeftColor, b.x, b.y, b.x, b.y + b.h],
    ] as const;
    const lines = sides.map(([w, style, color]) => ({ w: parseFloat(w) || 0, style, c: style === "none" ? null : paintOf(color) }));
    const drawn = lines.filter((l) => l.w > 0 && l.c);
    if (!drawn.length) return;
    const dash = (l: { style: string; w: number }) => (l.style === "dashed" ? `${l.w * 3} ${l.w * 2}` : l.style === "dotted" ? `${l.w} ${l.w * 1.5}` : undefined);
    const first = lines[0]!;
    if (lines.every((l) => l.w === first.w && l.c && l.c.hex === first.c?.hex && l.style === first.style)) {
      add(into, "rect", { x: b.x + first.w / 2, y: b.y + first.w / 2, width: Math.max(0, b.w - first.w), height: Math.max(0, b.h - first.w), rx, fill: "none", stroke: first.c!.hex, "stroke-opacity": first.c!.alpha, "stroke-width": first.w, "stroke-dasharray": dash(first) });
      return;
    }
    lines.forEach((l, i) => {
      if (!(l.w > 0) || !l.c) return;
      const [, , , x1, y1, x2, y2] = sides[i]!;
      const inset = l.w / 2;
      const [dx, dy] = [[0, inset], [-inset, 0], [0, -inset], [inset, 0]][i]!;
      add(into, "line", { x1: x1 + dx!, y1: y1 + dy!, x2: x2 + dx!, y2: y2 + dy!, stroke: l.c.hex, "stroke-opacity": l.c.alpha, "stroke-width": l.w, "stroke-dasharray": dash(l) });
    });
  }

  private picture(el: HTMLCanvasElement | HTMLImageElement, b: Box, into: Element): void {
    if (b.w <= 0 || b.h <= 0) return;
    try {
      let canvas: HTMLCanvasElement;
      if (el instanceof HTMLCanvasElement) {
        el.dispatchEvent(new CustomEvent(CAPTURE_EVENT));
        canvas = el;
      } else {
        canvas = document.createElement("canvas");
        canvas.width = el.naturalWidth;
        canvas.height = el.naturalHeight;
        canvas.getContext("2d")?.drawImage(el, 0, 0);
      }
      if (canvas.width && canvas.height) add(into, "image", { x: b.x, y: b.y, width: b.w, height: b.h, preserveAspectRatio: "none", href: canvas.toDataURL("image/png") });
    } catch {
      // A picture from another origin cannot be read; the rest of the figure still can.
    }
  }

  private text(node: Text, cs: CSSStyleDeclaration, into: Element): void {
    const color = paintOf(cs.color);
    if (!color) return;
    const raw = node.nodeValue ?? "";
    const lines: { text: string; x: number; y: number; r: number; h: number }[] = [];
    for (const w of raw.matchAll(/\S+/g)) {
      const range = document.createRange();
      range.setStart(node, w.index);
      range.setEnd(node, w.index + w[0].length);
      const r = this.box(range.getBoundingClientRect());
      if (r.w <= 0) continue;
      const last = lines[lines.length - 1];
      if (last && Math.abs(last.y - r.y) < r.h / 2) {
        last.text += ` ${w[0]}`;
        last.r = r.x + r.w;
      } else lines.push({ text: w[0], x: r.x, y: r.y, r: r.x + r.w, h: r.h });
    }
    const change = cs.textTransform;
    for (const l of lines) {
      const t = add(into, "text", {
        x: l.x,
        y: l.y + l.h * 0.79, // the baseline within a line of the console's typeface
        "font-family": fontOf(cs),
        "font-size": cs.fontSize,
        "font-weight": cs.fontWeight,
        "font-style": cs.fontStyle === "italic" ? "italic" : undefined,
        fill: color.hex,
        "fill-opacity": color.alpha < 1 ? color.alpha : undefined,
        // Another typeface has other widths: keep the text in the room it had.
        textLength: l.r - l.x,
        lengthAdjust: "spacingAndGlyphs",
      });
      t.textContent = change === "uppercase" ? l.text.toUpperCase() : change === "lowercase" ? l.text.toLowerCase() : l.text;
    }
  }
}

const MARGIN = 10;

export type FigureSvg = { text: string; width: number; height: number };

/** The panel as an SVG document, with `note` (where and when it is from) in small print under it. */
export function captureSvg(root: Element, note = ""): FigureSvg {
  const r = root.getBoundingClientRect();
  const width = Math.max(1, Math.ceil(r.width)) + 2 * MARGIN;
  const height = Math.max(1, Math.ceil(r.height)) + 2 * MARGIN + (note ? 14 : 0);
  const d = new Drawing({ left: r.left - MARGIN, top: r.top - MARGIN });
  const css = getComputedStyle(document.documentElement);
  const surface = paintOf(css.getPropertyValue("--c-surface").trim())?.hex ?? "#ffffff";
  add(d.svg, "rect", { width, height, fill: surface });
  d.walk(root, d.svg);
  if (note) {
    const t = add(d.svg, "text", { x: 12, y: height - 8, "font-family": FONT, "font-size": "10px", fill: paintOf(css.getPropertyValue("--c-fg-muted").trim())?.hex ?? "#555e6b" });
    t.textContent = note;
  }
  d.svg.setAttribute("width", String(width));
  d.svg.setAttribute("height", String(height));
  d.svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  return { text: new XMLSerializer().serializeToString(d.svg), width, height };
}

/** The figure as a PNG at least 2000 pixels wide, sharp on a projector. */
export async function svgToPng(f: FigureSvg): Promise<Blob> {
  const img = new Image();
  await new Promise<void>((ok, fail) => {
    img.onload = () => ok();
    img.onerror = () => fail(new Error("the figure could not be drawn"));
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(f.text)}`;
  });
  const scale = Math.min(4, Math.max(2, 2000 / f.width));
  const c = document.createElement("canvas");
  c.width = Math.round(f.width * scale);
  c.height = Math.round(f.height * scale);
  const ctx = c.getContext("2d");
  if (!ctx) throw new Error("no canvas");
  ctx.drawImage(img, 0, 0, c.width, c.height);
  return new Promise((ok, fail) => c.toBlob((b) => (b ? ok(b) : fail(new Error("no image"))), "image/png"));
}

const pause = (ms: number) => new Promise<void>((ok) => setTimeout(ok, ms));

/** Runs `work` with the console in its light colours, for paper and slides, then puts the dark ones back. */
export async function inLightColours<T>(work: () => T | Promise<T>): Promise<T> {
  const html = document.documentElement;
  if (!html.classList.contains("dark")) return work();
  html.classList.remove("dark");
  try {
    await pause(250); // charts on canvases draw again after they notice the change
    return await work();
  } finally {
    html.classList.add("dark");
  }
}

export function saveBlob(filename: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** "RSAM and events" at a time: rsam-and-events-20261225T0930Z. */
export function figureName(title: string, at: Date): string {
  const slug = title.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
  return `${slug || "figure"}-${at.toISOString().slice(0, 16).replace(/[-:]/g, "")}Z`;
}

/** Whether an element holds a chart: a drawing larger than an icon. */
export function holdsFigure(root: Element): boolean {
  for (const el of root.querySelectorAll("canvas, svg")) {
    if (el.closest("button, a")) continue;
    const own = el.closest("[data-figure-root]");
    if (own && own !== root && root.contains(own)) continue; // it has its own button
    const r = el.getBoundingClientRect();
    if (r.width >= 120 && r.height >= 60) return true;
  }
  return false;
}
