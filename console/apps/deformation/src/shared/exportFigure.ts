/** Saving what a page shows: its data as CSV, its figure as SVG or PNG (colours resolved from the current theme). */

export function download(filename: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const esc = (v: unknown) => {
  const s = v === null || v === undefined ? "" : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function toCsv(rows: unknown[][]): string {
  return rows.map((r) => r.map(esc).join(",")).join("\n") + "\n";
}

export function downloadCsv(filename: string, rows: unknown[][]) {
  download(filename, new Blob([toCsv(rows)], { type: "text/csv;charset=utf-8" }));
}

const PAINT = ["fill", "stroke", "stroke-opacity", "fill-opacity", "stroke-width", "stroke-dasharray", "font-size", "font-weight", "font-family", "opacity"];

/** A standalone copy of a figure: CSS variables and classes replaced by the colours they resolve to now. */
export function serialiseSvg(svg: SVGSVGElement): string {
  const copy = svg.cloneNode(true) as SVGSVGElement;
  const src = [svg, ...svg.querySelectorAll("*")];
  const dst = [copy, ...copy.querySelectorAll("*")];
  src.forEach((el, i) => {
    const cs = getComputedStyle(el);
    const out = dst[i] as SVGElement;
    for (const p of PAINT) {
      const v = cs.getPropertyValue(p);
      if (v) out.setAttribute(p, v);
    }
    out.removeAttribute("class");
    out.removeAttribute("style");
  });
  const w = svg.viewBox.baseVal?.width || svg.clientWidth;
  const h = svg.viewBox.baseVal?.height || svg.clientHeight;
  copy.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  copy.setAttribute("width", String(w));
  copy.setAttribute("height", String(h));
  copy.removeAttribute("aria-hidden");
  const bg = document.createElementNS("http://www.w3.org/2000/svg", "rect");
  bg.setAttribute("width", "100%");
  bg.setAttribute("height", "100%");
  bg.setAttribute("fill", getComputedStyle(document.body).backgroundColor || "#ffffff");
  copy.insertBefore(bg, copy.firstChild);
  return new XMLSerializer().serializeToString(copy);
}

export function downloadSvg(filename: string, svg: SVGSVGElement) {
  download(filename, new Blob([serialiseSvg(svg)], { type: "image/svg+xml" }));
}

export function downloadPng(filename: string, svg: SVGSVGElement, scale = 2) {
  const text = serialiseSvg(svg);
  const img = new Image();
  const w = svg.viewBox.baseVal?.width || svg.clientWidth;
  const h = svg.viewBox.baseVal?.height || svg.clientHeight;
  img.onload = () => {
    const c = document.createElement("canvas");
    c.width = w * scale;
    c.height = h * scale;
    const ctx = c.getContext("2d");
    if (!ctx) return;
    ctx.scale(scale, scale);
    ctx.drawImage(img, 0, 0, w, h);
    c.toBlob((b) => b && download(filename, b), "image/png");
  };
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(text)}`;
}

/** A figure by id: an svg marked data-figure, or the first svg inside an element marked data-figure-wrap (a map). */
export const figure = (id: string) => document.querySelector<SVGSVGElement>(`svg[data-figure="${id}"], [data-figure-wrap="${id}"] svg`);
