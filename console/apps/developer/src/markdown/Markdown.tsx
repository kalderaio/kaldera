import { createContext, useContext, type ReactNode } from "react";
import { Link, useLocation } from "react-router";
import { clsx } from "clsx";
import { AlertTriangle, Info, Lightbulb, Link2, OctagonAlert, type LucideIcon } from "lucide-react";
import { useT } from "@openkaldera/app-sdk";
import { CopyButton } from "@openkaldera/ui";
import { resolveHref } from "../content/links";
import { messages, type MessageKey } from "../messages";
import { language, tokenize, type Token } from "./highlight";
import { plain, type Block, type Callout, type ListItem } from "./parse";

type Ctx = { base: string; search: string };
const MarkdownContext = createContext<Ctx>({ base: "", search: "" });

const linkClass = "font-medium text-link underline decoration-link/40 underline-offset-2 hover:decoration-link";

function DocLink({ href, children }: { href: string; children: ReactNode }) {
  const { base, search } = useContext(MarkdownContext);
  const r = resolveHref(href, base);
  switch (r.kind) {
    case "route":
      return (
        <Link to={r.to} className={linkClass}>
          {children}
        </Link>
      );
    case "anchor":
      return (
        <Link to={{ search, hash: r.id }} className={linkClass}>
          {children}
        </Link>
      );
    case "external":
      return (
        <a href={r.href} target="_blank" rel="noopener noreferrer" className={linkClass}>
          {children}
        </a>
      );
    case "file":
      return (
        <span className="text-fg" title={r.path}>
          {children}
        </span>
      );
  }
}

const INLINE = /(\\[\\`*_{}[\]()#+\-.!|<>])|(`+)([\s\S]*?[^`])\2(?!`)|(\*\*|__)(?=\S)([\s\S]*?\S)\4|(\*|_)(?=[^\s*_])([\s\S]*?[^\s\\])\6(?!\w)|\[((?:[^\][]|\[[^\]]*\])+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)|<(https?:\/\/[^>\s]+)>/g;

/** Inline Markdown as React nodes: code, bold, italic, links and autolinks. Text stays text. */
export function Inline({ text }: { text: string }) {
  return <>{inline(text.replace(/\n/g, " "), "i")}</>;
}

function inline(text: string, key: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0;
  let n = 0;
  const re = new RegExp(INLINE.source, "g");
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const k = `${key}-${n++}`;
    if (m[1]) out.push(m[1].slice(1));
    else if (m[2]) out.push(<code key={k} className="rounded bg-surface-2 px-1 py-px font-mono text-[0.88em] text-fg">{m[3]!.replace(/^ (.*) $/, "$1")}</code>);
    else if (m[4]) out.push(<strong key={k} className="font-semibold text-fg">{inline(m[5]!, k)}</strong>);
    else if (m[6]) out.push(<em key={k}>{inline(m[7]!, k)}</em>);
    else if (m[8] !== undefined) out.push(<DocLink key={k} href={m[9]!}>{inline(m[8], k)}</DocLink>);
    else if (m[10]) out.push(<DocLink key={k} href={m[10]}>{m[10]}</DocLink>);
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

const TOKEN_CLASS: Record<Token["kind"], string | undefined> = {
  comment: "text-fg-subtle italic",
  string: "text-teal",
  number: "text-warn",
  keyword: "font-semibold text-accent",
  plain: undefined,
};

export function Code({ text, lang, label }: { text: string; lang: string; label?: string }) {
  const t = useT(messages);
  const tokens = tokenize(text, lang);
  return (
    <figure className="group relative min-w-0 overflow-hidden rounded-lg border border-line bg-surface-2">
      <figcaption className="flex items-center justify-between gap-2 border-b border-line px-3 py-1.5">
        <span className="font-mono text-xs text-fg-muted">{label ?? (lang ? language(lang) : t("codeBlock"))}</span>
        <CopyButton text={text} label={t("copyCode")} variant="ghost" />
      </figcaption>
      <pre tabIndex={0} aria-label={label ?? t("codeBlock")} className="overflow-x-auto p-3 font-mono text-[0.8125rem] leading-relaxed text-fg">
        <code>
          {tokens.map((tk, i) => (TOKEN_CLASS[tk.kind] ? <span key={i} className={TOKEN_CLASS[tk.kind]}>{tk.text}</span> : tk.text))}
        </code>
      </pre>
    </figure>
  );
}

const CALLOUTS: Record<Callout, { icon: LucideIcon; box: string; text: string }> = {
  note: { icon: Info, box: "border-info/40 bg-info-soft", text: "text-info" },
  tip: { icon: Lightbulb, box: "border-ok/40 bg-ok-soft", text: "text-ok" },
  important: { icon: Info, box: "border-accent/40 bg-accent-soft", text: "text-accent" },
  warning: { icon: AlertTriangle, box: "border-warn/40 bg-warn-soft", text: "text-warn" },
  caution: { icon: OctagonAlert, box: "border-bad/40 bg-bad-soft", text: "text-bad" },
};

function Heading({ level, text, id }: { level: number; text: string; id: string }) {
  const t = useT(messages);
  const { search } = useContext(MarkdownContext);
  const H = `h${level}` as "h2";
  const size = level <= 2 ? "type-heading mt-10 border-b border-line pb-2" : level === 3 ? "type-subheading mt-8" : "mt-6 text-sm font-semibold";
  return (
    <H id={`sec-${id}`} className={clsx("group scroll-mt-24 text-fg", size)}>
      <Inline text={text} />
      <Link
        to={{ search, hash: id }}
        aria-label={t("linkToSection")}
        className="ms-2 inline-flex align-middle text-fg-subtle opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
      >
        <Link2 aria-hidden className="size-4" />
      </Link>
    </H>
  );
}

function List({ ordered, start, items, depth }: { ordered: boolean; start: number; items: ListItem[]; depth: number }) {
  const L = ordered ? "ol" : "ul";
  const marker = ordered ? "list-decimal" : depth % 2 ? "list-[circle]" : "list-disc";
  return (
    <L start={ordered && start !== 1 ? start : undefined} className={clsx("space-y-1.5 ps-6 marker:text-fg-subtle", marker)}>
      {items.map((it, j) => (
        <li key={j} className={it.task !== null ? "-ms-6 list-none" : undefined}>
          {it.task !== null && (
            <span aria-hidden className="me-1.5 font-mono">
              {it.task ? "☑" : "☐"}
            </span>
          )}
          <Inline text={it.text} />
          {it.children.length > 0 && (
            <div className="mt-1.5 space-y-2">
              <Blocks blocks={it.children} depth={depth + 1} shift={0} />
            </div>
          )}
        </li>
      ))}
    </L>
  );
}

function Blocks({ blocks, depth, shift }: { blocks: Block[]; depth: number; shift: number }) {
  const t = useT(messages);
  return (
    <>
      {blocks.map((b, i) => {
        switch (b.kind) {
          case "heading":
            return <Heading key={i} level={Math.max(2, Math.min(6, b.level + shift))} text={b.text} id={b.id} />;
          case "paragraph":
            return (
              <p key={i}>
                <Inline text={b.text} />
              </p>
            );
          case "list":
            return <List key={i} ordered={b.ordered} start={b.start} items={b.items} depth={depth} />;
          case "code":
            return <Code key={i} text={b.text} lang={b.lang} />;
          case "rule":
            return <hr key={i} className="my-6 border-line" />;
          case "table":
            return (
              <div key={i} className="overflow-x-auto rounded-lg border border-line" tabIndex={0} role="region" aria-label={t("tableRegion", { n: b.n, columns: b.header.map(plain).filter(Boolean).join(", ") })}>
                <table className="w-full border-collapse text-[0.8125rem]">
                  <thead className="bg-surface-2">
                    <tr>
                      {b.header.map((c, j) => (
                        <th key={j} scope="col" className={clsx("border-b border-line px-3 py-2 font-semibold text-fg", b.align[j] === "right" ? "text-end" : b.align[j] === "center" ? "text-center" : "text-start")}>
                          <Inline text={c} />
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {b.rows.map((r, j) => (
                      <tr key={j} className="border-b border-line last:border-b-0">
                        {r.map((c, x) => (
                          <td key={x} className={clsx("px-3 py-2 align-top", b.align[x] === "right" ? "text-end" : b.align[x] === "center" ? "text-center" : undefined)}>
                            <Inline text={c} />
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          case "quote": {
            if (!b.callout)
              return (
                <blockquote key={i} className="space-y-2 border-s-4 border-line ps-4 text-fg-muted">
                  <Blocks blocks={b.blocks} depth={depth} shift={shift} />
                </blockquote>
              );
            const c = CALLOUTS[b.callout];
            return (
              <aside key={i} className={clsx("flex gap-3 rounded-lg border px-4 py-3", c.box)}>
                <c.icon aria-hidden className={clsx("mt-0.5 size-4 shrink-0", c.text)} />
                <div className="min-w-0 space-y-2">
                  <div className={clsx("text-xs font-semibold uppercase tracking-wide", c.text)}>{t(`callout_${b.callout}` as MessageKey)}</div>
                  <Blocks blocks={b.blocks} depth={depth} shift={shift} />
                </div>
              </aside>
            );
          }
        }
      })}
    </>
  );
}

/**
 * A document's blocks, at a comfortable reading size. The highest heading in `blocks` is drawn as `top` (h2 under
 * the page's h1), so heading levels never skip.
 */
export function Markdown({ blocks, base, top = 2 }: { blocks: Block[]; base: string; top?: number }) {
  const { search } = useLocation();
  const levels = blocks.filter((b) => b.kind === "heading").map((b) => (b as { level: number }).level);
  const shift = levels.length ? top - Math.min(...levels) : 0;
  return (
    <MarkdownContext.Provider value={{ base, search }}>
      <div className="space-y-4 text-[0.9375rem] leading-7 text-fg [&>h2:first-child]:mt-0 [&>h3:first-child]:mt-0">
        <Blocks blocks={blocks} depth={0} shift={shift} />
      </div>
    </MarkdownContext.Provider>
  );
}
