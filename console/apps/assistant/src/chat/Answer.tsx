import { Fragment, useState } from "react";
import clsx from "clsx";
import { CircleCheck, CircleX, Loader2, ThumbsDown, ThumbsUp } from "lucide-react";
import { Link } from "react-router";
import { formatNumber, useT } from "@openkaldera/app-sdk";
import { Alert, Select } from "@openkaldera/ui";
import type { Citation } from "../contract_gen";
import type { FeedbackReason } from "../api";
import type { LiveTool, LiveTurn, Segment } from "../live";
import { assistantMessages } from "../messages";
import { BlockView, isViewBlock } from "./blocks/BlockView";
import { ClassificationCard } from "./blocks/ClassificationCard";
import { DraftCard } from "./DraftCard";

type T = ReturnType<typeof useT<keyof typeof assistantMessages.en>>;

/** A console route from a citation or a block; anything else (another origin, a script URL) is not a link. */
export const consoleRoute = (href: string) => (href.startsWith("/") && !href.startsWith("//") ? href : null);

const CITE = /\[(c\d+)\]/g;

/** Plain paragraphs, with [c3] handles turned into links to their sources once the citations are known. */
export function CitedText({ text, citations, live }: { text: string; citations: Citation[]; live?: boolean }) {
  const t = useT(assistantMessages);
  const byHandle = new Map(citations.map((c, i) => [c.handle, { c, n: i + 1 }]));
  const paragraphs = text.split(/\n{2,}/).filter((p) => p.trim() !== "");
  return (
    <>
      {paragraphs.map((p, i) => (
        <p key={i} className="whitespace-pre-wrap break-words text-sm leading-relaxed text-fg">
          {p.split(CITE).map((part, j) => {
            if (j % 2 === 0) return <Fragment key={j}>{part}</Fragment>;
            const hit = byHandle.get(part);
            const to = hit && consoleRoute(hit.c.href);
            if (!hit || !to) return live ? <span key={j} className="text-xs text-fg-subtle">[{part}]</span> : null;
            return (
              <Link
                key={j}
                to={to}
                aria-label={t("citeLink", { n: hit.n, label: hit.c.label })}
                title={hit.c.label}
                className="mx-0.5 inline-flex min-w-5 items-center justify-center rounded bg-accent-soft px-1 align-baseline text-xs font-semibold text-accent hover:underline focus-visible:outline-2 focus-visible:outline-accent"
              >
                {hit.n}
              </Link>
            );
          })}
          {live && i === paragraphs.length - 1 && <span aria-hidden className="ms-0.5 inline-block h-3.5 w-1.5 animate-pulse bg-fg-subtle align-middle" />}
        </p>
      ))}
    </>
  );
}

export function Segments({ segments, citations, conversation = null }: { segments: Segment[]; citations: Citation[]; conversation?: string | null }) {
  return (
    <div className="flex flex-col gap-2">
      {segments.map((s, i) =>
        s.kind === "text" ? (
          <CitedText key={i} text={s.text} citations={citations} live={s.live} />
        ) : s.block.kind === "text" ? (
          <CitedText key={s.block.id || i} text={s.block.text} citations={citations} />
        ) : isViewBlock(s.block) ? (
          <BlockView key={s.block.id || i} block={s.block} conversation={conversation} rows={s.rows} />
        ) : s.block.kind === "draft" ? (
          <DraftCard key={s.block.id || i} block={s.block} conversation={conversation} />
        ) : (
          <ClassificationCard key={s.block.id || i} block={s.block} citations={citations} />
        ),
      )}
    </div>
  );
}

/** Tool activity as one quiet line: what is being read now, then how many sources were read. */
export function ToolsLine({ tools, running }: { tools: LiveTool[]; running: boolean }) {
  const t = useT(assistantMessages);
  if (tools.length === 0) return null;
  const now = [...tools].reverse().find((x) => !x.done);
  const failed = tools.filter((x) => x.done && x.ok === false).length;
  const read = tools.filter((x) => x.ok !== false).length;
  if (running && now) {
    return (
      <p className="flex items-center gap-1.5 text-xs text-fg-muted">
        <Loader2 aria-hidden className="size-3.5 animate-spin motion-reduce:animate-none" />
        {t("toolRunning", { label: now.label || now.tool })}
      </p>
    );
  }
  return (
    <details className="text-xs text-fg-muted">
      <summary className="cursor-pointer select-none rounded hover:text-fg focus-visible:outline-2 focus-visible:outline-accent">
        {t("toolsRead", { count: read })}
        {failed > 0 && ` · ${t("toolsFailed", { count: failed })}`}
      </summary>
      <ul className="mt-1 flex flex-col gap-0.5 ps-4">
        {tools.map((x) => (
          <li key={x.call} className="flex items-center gap-1.5">
            {x.ok === false ? <CircleX aria-hidden className="size-3.5 text-bad" /> : <CircleCheck aria-hidden className="size-3.5 text-ok" />}
            <span className="min-w-0 truncate">{x.label || x.tool}</span>
            {x.ms !== undefined && <span className="tabular-nums text-fg-subtle">{formatNumber(x.ms / 1000, { maximumFractionDigits: 1 })} s</span>}
            {x.ok === false && <span className="sr-only">{t("toolFailed")}</span>}
          </li>
        ))}
      </ul>
    </details>
  );
}

export function Sources({ citations }: { citations: Citation[] }) {
  const t = useT(assistantMessages);
  const shown = citations.map((c, i) => ({ c, n: i + 1, to: consoleRoute(c.href) })).filter((x) => x.to);
  if (shown.length === 0) return null;
  return (
    <nav aria-label={t("sources")} className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-xs text-fg-muted">
      <span className="font-medium">{t("sources")}:</span>
      {shown.map(({ c, n, to }) => (
        <Link key={c.handle} to={to!} className="text-link hover:underline focus-visible:outline-2 focus-visible:outline-accent">
          {n} {c.label}
        </Link>
      ))}
    </nav>
  );
}

export function problemText(t: T, p: NonNullable<LiveTurn["problem"]>): { header: string; body?: string } {
  switch (p.kind) {
    case "off":
      return { header: t("problemOff") };
    case "forbidden":
      return { header: t("problemForbidden") };
    case "running":
      return { header: t("problemRunning") };
    case "limit":
      return { header: t("problemLimit") };
    case "siteCapped":
      return { header: t("siteCapped") };
    case "notImplemented":
      return { header: t("problemNotImplemented") };
    case "iam":
      return { header: t("problemIam") };
    case "unreachable":
      return { header: t("problemUnreachable") };
    case "stream":
      return { header: t("problemStream"), body: p.message || undefined };
    default:
      return { header: t("problemFailed"), body: p.message };
  }
}

export function Problem({ problem }: { problem: NonNullable<LiveTurn["problem"]> }) {
  const t = useT(assistantMessages);
  const { header, body } = problemText(t, problem);
  return (
    <Alert type={problem.kind === "limit" || problem.kind === "siteCapped" || problem.kind === "running" ? "warning" : "error"} header={header} announce={false}>
      {body}
    </Alert>
  );
}

const REASONS: FeedbackReason[] = ["wrong", "unsupported", "incomplete", "unclear", "other"];

/** Thumbs up or down; down asks why. */
export function Feedback({ value, onRate, busy }: { value: "up" | "down" | null | undefined; onRate: (rating: "up" | "down", reason?: FeedbackReason) => void; busy: boolean }) {
  const t = useT(assistantMessages);
  const [asking, setAsking] = useState(false);
  const btn = (on: boolean) =>
    clsx("flex size-7 items-center justify-center rounded-md hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-50", on ? "text-accent" : "text-fg-subtle");
  return (
    <div className="flex flex-wrap items-center gap-1">
      <button type="button" className={btn(value === "up")} aria-pressed={value === "up"} aria-label={t("rateUp")} title={t("rateUp")} disabled={busy} onClick={() => (setAsking(false), onRate("up"))}>
        <ThumbsUp aria-hidden className="size-3.5" />
      </button>
      <button type="button" className={btn(value === "down")} aria-pressed={value === "down"} aria-label={t("rateDown")} title={t("rateDown")} disabled={busy} onClick={() => setAsking(true)}>
        <ThumbsDown aria-hidden className="size-3.5" />
      </button>
      {asking && (
        <Select
          aria-label={t("rateReason")}
          fieldSize="xs"
          width="auto"
          placeholder={t("rateReason")}
          value=""
          options={REASONS.map((r) => ({ value: r, label: t(`reason_${r}`) }))}
          onChange={(e) => {
            setAsking(false);
            onRate("down", e.target.value as FeedbackReason);
          }}
        />
      )}
    </div>
  );
}
