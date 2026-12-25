import type { ReactNode } from "react";
import { parseBlocks } from "./parseMarkdown";

/** Inline Markdown as React nodes: `code`, **bold**, *italic*, [text](url). Only http(s) and mailto links are links. */
export function inline(text: string, key = "i"): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(`[^`]+`)|(\*\*[^*]+\*\*)|(\*[^*\s][^*]*\*)|(\[[^\]]+\]\([^)\s]+\))/g;
  let last = 0;
  let n = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const tok = m[0];
    const k = `${key}-${n++}`;
    if (m[1]) out.push(<code key={k} className="rounded bg-surface-2 px-1 font-mono text-[0.9em]">{tok.slice(1, -1)}</code>);
    else if (m[2]) out.push(<strong key={k}>{inline(tok.slice(2, -2), k)}</strong>);
    else if (m[3]) out.push(<em key={k}>{inline(tok.slice(1, -1), k)}</em>);
    else {
      const lm = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(tok)!;
      const href = lm[2]!;
      out.push(
        /^(https?:|mailto:)/i.test(href) ? (
          <a key={k} href={href} target="_blank" rel="noopener noreferrer" className="text-link underline">
            {lm[1]}
          </a>
        ) : (
          <span key={k}>{lm[1]}</span>
        ),
      );
    }
    last = m.index + tok.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

/**
 * Renders Markdown. The document's highest heading becomes level `base` (the drawer's own heading is above it),
 * and the others follow, so heading levels never skip.
 */
export function Markdown({ source, base = 3 }: { source: string; base?: number }) {
  const blocks = parseBlocks(source);
  const top = Math.min(6, ...blocks.map((b) => (b.kind === "heading" ? b.level : 6)));
  return (
    <div className="space-y-3 text-sm leading-relaxed text-fg">
      {blocks.map((b, i) => {
        const k = `b${i}`;
        switch (b.kind) {
          case "heading": {
            const level = Math.min(6, base + b.level - top);
            const H = `h${level}` as "h3";
            return (
              <H key={k} className={level <= 3 ? "pt-2 text-base font-semibold" : "pt-1 text-sm font-semibold"}>
                {inline(b.text, k)}
              </H>
            );
          }
          case "paragraph":
            return <p key={k}>{inline(b.text, k)}</p>;
          case "list": {
            const L = b.ordered ? "ol" : "ul";
            return (
              <L key={k} className={b.ordered ? "list-decimal space-y-1 ps-5" : "list-disc space-y-1 ps-5"}>
                {b.items.map((it, j) => {
                  // A task list item ("[ ] …", "[x] …") shows a box; it is a printed checklist, so the box is decoration.
                  const task = /^\[( |x|X)\]\s+/.exec(it);
                  return (
                    <li key={j} className={task ? "list-none -ms-5" : undefined}>
                      {task && (
                        <span aria-hidden className="me-1.5 font-mono">
                          {task[1] === " " ? "☐" : "☑"}
                        </span>
                      )}
                      {inline(task ? it.slice(task[0].length) : it, `${k}-${j}`)}
                    </li>
                  );
                })}
              </L>
            );
          }
          case "code":
            return (
              <pre key={k} className="overflow-x-auto rounded-lg bg-surface-2 p-3 font-mono text-xs" tabIndex={0}>
                <code>{b.text}</code>
              </pre>
            );
          case "table":
            return (
              <div key={k} className="overflow-x-auto" tabIndex={0}>
                <table className="w-full border-collapse text-xs">
                  <thead>
                    <tr>
                      {b.header.map((c, j) => (
                        <th key={j} scope="col" className="border-b border-line px-2 py-1 text-start font-semibold">
                          {inline(c, `${k}-h${j}`)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {b.rows.map((r, j) => (
                      <tr key={j}>
                        {r.map((c, x) => (
                          <td key={x} className="border-b border-line px-2 py-1 align-top">
                            {inline(c, `${k}-${j}-${x}`)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          case "quote":
            return (
              <blockquote key={k} className="border-s-2 border-line ps-3 text-fg-muted">
                {inline(b.text, k)}
              </blockquote>
            );
        }
      })}
    </div>
  );
}
