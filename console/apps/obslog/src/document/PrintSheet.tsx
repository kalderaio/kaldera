/** The document alone on A4 when the browser prints or saves as PDF, with its footer and page numbers. */
import { useEffect } from "react";
import { createPortal } from "react-dom";
import type { Report, ReportDocument } from "../api/schemas";
import { Paper } from "./Paper";
import { WORDS } from "./words";

const css = (s: string) => `"${s.replace(/[\\"<\n\r]/g, (c) => `\\${c.charCodeAt(0).toString(16)} `)}"`;

export function PrintSheet({ doc, report, name }: { doc: ReportDocument; report: Report; name: string }) {
  const w = WORDS[doc.language];
  // The browser offers the page's title as the PDF's file name.
  useEffect(() => {
    let before = document.title;
    const on = () => {
      before = document.title;
      document.title = name;
    };
    const off = () => {
      document.title = before;
    };
    window.addEventListener("beforeprint", on);
    window.addEventListener("afterprint", off);
    return () => {
      window.removeEventListener("beforeprint", on);
      window.removeEventListener("afterprint", off);
    };
  }, [name]);
  const box = `font: 8pt sans-serif; color: #444;`;
  const rules = `
.report-print-sheet { display: none; }
@page {
  size: A4;
  margin: 18mm 20mm 20mm;
  ${report.status === "signed" ? "" : `@top-right { content: ${css(w.draft)}; ${box} }`}
  @bottom-left { content: ${css(doc.footer)}; ${box} }
  @bottom-right { content: ${css(`${w.page} `)} counter(page) ${css(` ${w.of} `)} counter(pages); ${box} }
}
@media print {
  html, body { background: #fff !important; height: auto !important; overflow: visible !important; }
  body > *:not(.report-print-sheet) { display: none !important; }
  .report-print-sheet { display: block; print-color-adjust: exact; -webkit-print-color-adjust: exact; }
}`;
  return createPortal(
    <div className="report-print-sheet light-paper">
      <style>{rules}</style>
      <Paper doc={doc} report={report} />
    </div>,
    document.body,
  );
}
