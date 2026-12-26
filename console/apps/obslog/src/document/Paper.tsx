/** A report's document as it prints: the letterhead, the text with its values in place, tables, charts and pictures, on white A4. */
import { Fragment, type ReactNode } from "react";
import { usePicture } from "../api/hooks";
import type { Block, Report, ReportDocument } from "../api/schemas";
import { pieces } from "./fill";
import { DocChart } from "./Figures";
import { DocTable } from "./Tables";
import { docDate, WORDS } from "./words";

type Wrap = (block: Block, node: ReactNode) => ReactNode;

/** One document. `wrap` lets an editor put its controls around each block; without it, blocks left out are not shown. */
export function Paper({ doc, report, wrap }: { doc: ReportDocument; report: Report; wrap?: Wrap }) {
  const w = WORDS[doc.language];
  return (
    <div lang={doc.language} className="flex flex-col gap-3 text-[0.9375rem] leading-relaxed text-fg print:text-[11pt] print:leading-normal">
      {report.corrected_by && <p className="font-semibold text-warn">{w.superseded}</p>}
      {report.corrects && <p className="text-sm">{w.correction(report.version - 1, report.correction_note)}</p>}
      {doc.blocks.map((b) => {
        if (wrap) return <Fragment key={b.id}>{wrap(b, <BlockView block={b} doc={doc} report={report} />)}</Fragment>;
        return b.skipped ? null : <BlockView key={b.id} block={b} doc={doc} report={report} />;
      })}
    </div>
  );
}

/** The sheet the document lies on, on screen. */
export const Sheet = ({ children }: { children: ReactNode }) => (
  <div className="light-paper mx-auto w-full max-w-[210mm] rounded-sm border border-line bg-white p-5 text-fg shadow-card sm:px-[18mm] sm:py-[16mm]">{children}</div>
);

export function BlockView({ block: b, doc, report }: { block: Block; doc: ReportDocument; report: Report }) {
  const w = WORDS[doc.language];
  const say = (s: string) => <Inline text={s} values={doc.values} />;
  const caption = b.text.trim() ? <figcaption className="mt-1.5 text-center text-[0.875em]">{say(b.text)}</figcaption> : null;
  switch (b.type) {
    case "letterhead":
      return (
        <div className="flex items-center gap-4 border-b-2 border-[#121735] pb-3">
          {doc.letterhead.logo && <Img id={doc.letterhead.logo} alt={w.logo} className="h-16 w-auto shrink-0 object-contain" />}
          <div className="min-w-0 flex-1 text-center">
            {doc.letterhead.lines.map((l, i) => <p key={i} className={i === 0 ? "text-[1.15em] font-bold" : "text-[0.875em]"}>{say(l)}</p>)}
          </div>
        </div>
      );
    case "heading":
      return b.show === "title"
        ? <h2 className="my-2 whitespace-pre-line text-center text-[1.25em] font-bold leading-snug">{say(b.text)}</h2>
        : <h3 className="mt-2 break-after-avoid font-bold">{say(b.text)}</h3>;
    case "text":
      return <Prose text={b.text} values={doc.values} />;
    case "table":
      return <figure className="break-inside-avoid"><DocTable block={b} doc={doc} report={report} />{caption}</figure>;
    case "chart":
      return <figure className="break-inside-avoid"><DocChart block={b} doc={doc} report={report} />{caption}</figure>;
    case "picture":
      return (
        <figure className="break-inside-avoid">
          {b.picture
            ? <Img id={b.picture} alt={b.text.trim() ? pieces(b.text, doc.values).map((p) => p.text).join("") : w.picture} className="mx-auto max-h-[110mm] w-auto max-w-full object-contain" />
            : <div className="flex h-32 items-center justify-center border border-dashed border-line text-sm text-fg-muted">{w.picture}</div>}
          {caption}
        </figure>
      );
    case "signature":
      return (
        <div className="ms-auto mt-6 w-fit min-w-[55mm] break-inside-avoid text-center">
          <p className="whitespace-pre-line">{say(b.text)}</p>
          {report.signed_by && report.signed_at && <p className="mt-1 text-[0.8em]">{w.signed(report.signed_by, docDate(report.signed_at, doc.language, report.timezone))}</p>}
        </div>
      );
    case "page_break":
      return <div className="break-after-page border-t border-dashed border-line print:border-0" />;
  }
}

function Inline({ text, values }: { text: string; values: Record<string, string> }) {
  return text.split("**").map((part, i) => {
    const body = pieces(part, values).map((p, k) =>
      p.missing ? <mark key={k} className="rounded-sm bg-warn-soft px-0.5 text-warn">{p.text}</mark> : <Fragment key={k}>{p.text}</Fragment>);
    return i % 2 ? <strong key={i}>{body}</strong> : <Fragment key={i}>{body}</Fragment>;
  });
}

/** Paragraphs parted by blank lines; lines that start with "- " or "1. " make lists. */
export function Prose({ text, values }: { text: string; values: Record<string, string> }) {
  const parts = text.trim().split(/\n\s*\n/).flatMap(groups);
  return (
    <div className="flex flex-col gap-2">
      {parts.map((g, i) => {
        if (g.kind === "p") return <p key={i} className="whitespace-pre-line">{<Inline text={g.lines.join("\n")} values={values} />}</p>;
        const items = g.lines.map((l, k) => <li key={k}><Inline text={l} values={values} /></li>);
        return g.kind === "ul" ? <ul key={i} className="list-disc ps-6">{items}</ul> : <ol key={i} start={g.start} className="list-decimal ps-6">{items}</ol>;
      })}
    </div>
  );
}

type Group = { kind: "p" | "ul" | "ol"; lines: string[]; start?: number };

function groups(part: string): Group[] {
  const out: Group[] = [];
  for (const line of part.split("\n")) {
    const ul = /^\s*-\s+(.*)$/.exec(line);
    const ol = /^\s*(\d+)[.)]\s+(.*)$/.exec(line);
    const kind = ul ? "ul" : ol ? "ol" : "p";
    const body = ul?.[1] ?? ol?.[2] ?? line;
    const last = out.at(-1);
    if (last?.kind === kind) last.lines.push(body);
    else out.push({ kind, lines: [body], ...(ol ? { start: Number(ol[1]) } : {}) });
  }
  return out;
}

function Img({ id, alt, className }: { id: string; alt: string; className: string }) {
  const q = usePicture(id);
  return q.data ? <img src={q.data} alt={alt} className={className} /> : <span role="img" aria-label={alt} className="inline-block h-16 w-16 bg-surface-2" />;
}
