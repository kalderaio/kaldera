/** A report's document as it prints: the letterhead, the text with its values in place, tables, charts and pictures. */
import type { ReactNode } from "react";
import type { Block, Report, ReportDocument } from "../api/schemas";
import { DocChart } from "./Figures";
import { plain, readLine, readText, type Align, type Inline } from "./marks";
import "./paper.css";
import { Img } from "./Picture";
import { DocTable } from "./Tables";
import { docDate, WORDS } from "./words";

export function Paper({ doc, report }: { doc: ReportDocument; report: Report }) {
  return (
    <>
      <Standing report={report} language={doc.language} />
      <div lang={doc.language} className="doc-paper doc-static">
        {doc.blocks.map((b) => (b.skipped ? null : <BlockView key={b.id} block={b} doc={doc} report={report} />))}
      </div>
    </>
  );
}

/** Whether the report corrects another, or was itself corrected. */
export function Standing({ report, language }: { report: Report; language: "en" | "id" }) {
  const w = WORDS[language];
  if (!report.corrected_by && !report.corrects) return null;
  return (
    <div lang={language} className="mb-3 text-[10pt] text-fg">
      {report.corrected_by && <p className="font-semibold text-warn">{w.superseded}</p>}
      {report.corrects && <p>{w.correction(report.version - 1, report.correction_note)}</p>}
    </div>
  );
}

/** A table's, chart's or picture's own part, without its caption. */
export function Media({ block: b, doc, report }: { block: Block; doc: ReportDocument; report: Report }) {
  if (b.type === "table") return <DocTable block={b} doc={doc} report={report} />;
  if (b.type === "chart") return <DocChart block={b} doc={doc} report={report} />;
  const w = WORDS[doc.language];
  return b.picture
    ? <Img id={b.picture} alt={b.text.trim() ? plain(b.text, doc.values) : w.picture} className="doc-picture" width={b.width} />
    : <div className="flex h-32 items-center justify-center border border-dashed border-line text-sm text-fg-muted">{w.picture}</div>;
}

export function SignedBy({ report, language }: { report: Report; language: "en" | "id" }) {
  if (!report.signed_by || !report.signed_at) return null;
  return <p className="mt-1 text-[0.8em]">{WORDS[language].signed(report.signed_by, docDate(report.signed_at, language, report.timezone))}</p>;
}

const aligned = (align?: Align) => (align ? { textAlign: align } : undefined);

function BlockView({ block: b, doc, report }: { block: Block; doc: ReportDocument; report: Report }) {
  const say = (body: Inline[]) => <Words body={body} values={doc.values} />;
  const line = readLine(b.text);
  switch (b.type) {
    case "letterhead":
      return (
        <div className="doc-letterhead">
          {doc.letterhead.logo && <Img id={doc.letterhead.logo} alt={WORDS[doc.language].logo} />}
          <div className="doc-letterhead-lines">{doc.letterhead.lines.map((l, i) => <div key={i}>{say(readLine(l).body)}</div>)}</div>
        </div>
      );
    case "heading": {
      const Tag = b.show === "sub" ? "h3" : "h2";
      return <Tag className={`doc-h ${b.show === "title" ? "doc-title" : b.show === "sub" ? "doc-sub" : ""}`} style={aligned(line.align)}>{say(line.body)}</Tag>;
    }
    case "text":
      return (
        <div className="doc-prose">
          {readText(b.text).map((p, i) => {
            if (p.kind === "p") return <p key={i} style={aligned(p.align)}>{p.body.length ? say(p.body) : <br />}</p>;
            const items = p.items.map((x, k) => <li key={k}><p>{say(x)}</p></li>);
            return p.kind === "ul" ? <ul key={i}>{items}</ul> : <ol key={i} start={p.start}>{items}</ol>;
          })}
        </div>
      );
    case "signature":
      return (
        <div className="doc-signature">
          {say(line.body)}
          <SignedBy report={report} language={doc.language} />
        </div>
      );
    case "page_break":
      return <div className="doc-break" />;
    default:
      return (
        <figure>
          <Media block={b} doc={doc} report={report} />
          {b.text.trim() && <figcaption>{say(line.body)}</figcaption>}
        </figure>
      );
  }
}

function Words({ body, values }: { body: Inline[]; values: Record<string, string> }) {
  return body.map((x, i) => {
    let el: ReactNode;
    if ("br" in x) return <br key={i} />;
    if ("text" in x) el = x.text;
    else el = Object.hasOwn(values, x.code) ? values[x.code] : <mark className="doc-value" data-missing="">{`{${x.code}}`}</mark>;
    if (x.u) el = <u>{el}</u>;
    if (x.i) el = <em>{el}</em>;
    if (x.b) el = <strong>{el}</strong>;
    return <span key={i}>{el}</span>;
  });
}
