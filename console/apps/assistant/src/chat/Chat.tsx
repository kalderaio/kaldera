import { useEffect, useLayoutEffect, useRef, useState } from "react";
import clsx from "clsx";
import { ArrowUp, Eye, PowerOff, Sparkles, Square, X } from "lucide-react";
import { Link } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import { takeAssistantSnapshot, useAssistantSnapshotOffered, useT, type AssistantPageContext, type AssistantPanelProps } from "@openkaldera/app-sdk";
import { ApiError } from "@openkaldera/sdk";
import { Alert, Badge, Button, Checkbox, EmptyState, ErrorState, Loading } from "@openkaldera/ui";
import { useConversation, useRate, useStatus, type StoredTurn } from "../api";
import { chipParts, toPageContext } from "../context";
import { ask, cancel, isRunning, problemKind, useLiveTurn, type LiveTool, type LiveTurn, type Segment } from "../live";
import { assistantMessages } from "../messages";
import { pngImage, type TurnImage } from "../stream";
import { Feedback, Problem, Segments, Sources, ToolsLine } from "./Answer";

/** The paragraphs finished so far: all but the last while the text still streams. */
export function finishedParagraphs(text: string, streaming: boolean): string[] {
  const parts = text.split(/\n{2,}/).map((p) => p.replace(/\[c\d+\]/g, "").trim()).filter(Boolean);
  return streaming ? parts.slice(0, -1) : parts;
}

const liveText = (segs: Segment[]) => segs.map((s) => (s.kind === "text" ? s.text : s.block.kind === "text" ? s.block.text : "")).join("\n\n");

/** Announces the answer per finished paragraph, never per token, and says when it ends. */
function useAnnouncer(live: LiveTurn | null) {
  const t = useT(assistantMessages);
  const [message, setMessage] = useState("");
  const seen = useRef({ question: "", n: 0, ended: false });
  useEffect(() => {
    if (!live) return;
    const running = isRunning(live);
    const done = finishedParagraphs(liveText(live.segments), running);
    // An answer that had already ended when the panel opened is not read out again.
    if (seen.current.question !== live.question) seen.current = { question: live.question, n: running ? 0 : done.length, ended: !running };
    const out = done.slice(seen.current.n);
    seen.current.n = Math.max(seen.current.n, done.length);
    if (!running && !seen.current.ended) {
      seen.current.ended = true;
      out.push(live.status === "cancelled" ? t("announceStopped") : live.status === "failed" ? t("announceFailed") : t("announceDone"));
    }
    if (out.length > 0) setMessage(out.join(" "));
  }, [live, t]);
  return message;
}

type ShownTurn = {
  key: string;
  id: string | null;
  question: string;
  segments: Segment[];
  tools: LiveTool[];
  citations: StoredTurn["citations"];
  status: LiveTurn["status"] | StoredTurn["status"];
  problem?: LiveTurn["problem"];
  stop?: string;
  feedback?: "up" | "down" | null;
  live: boolean;
};

function fromStored(x: StoredTurn): ShownTurn {
  return {
    key: x.id,
    id: x.id,
    question: x.question,
    segments: x.blocks.map((block) => ({ kind: "block", block })),
    tools: x.tools.map((tool, i) => ({ call: tool.call ?? String(i), tool: tool.tool ?? "", label: tool.tool ?? "", ok: tool.ok, ms: tool.ms, done: true })),
    citations: x.citations,
    status: x.status,
    stop: x.stop,
    feedback: x.feedback,
    live: false,
  };
}

function fromLive(x: LiveTurn): ShownTurn {
  return { key: `live:${x.id ?? x.question}`, id: x.id, question: x.question, segments: x.segments, tools: x.tools, citations: [], status: x.status, problem: x.problem, stop: x.stop, live: true };
}

/** The stored turns with the one being answered: the live copy wins until the stored one has finished. */
export function mergeTurns(stored: StoredTurn[], live: LiveTurn | null): ShownTurn[] {
  const out = stored.filter((x) => !(live && x.id === live.id && (isRunning(live) || x.status === "running"))).map(fromStored);
  if (live && !(live.id && stored.some((x) => x.id === live.id && x.status !== "running" && !isRunning(live)))) out.push(fromLive(live));
  return out;
}

const STOP_NOTES: Record<string, "stopRefusal" | "stopLength" | "stopTools" | "stopTime"> = {
  refusal: "stopRefusal",
  max_tokens: "stopLength",
  cap_tokens: "stopLength",
  cap_tool_calls: "stopTools",
  cap_time: "stopTime",
};

function TurnView({ turn, conversation, compact }: { turn: ShownTurn; conversation: string | null; compact: boolean }) {
  const t = useT(assistantMessages);
  const rate = useRate(conversation ?? "");
  const running = turn.status === "sending" || turn.status === "streaming" || turn.status === "running";
  return (
    <article aria-label={t("turnLabel", { question: turn.question.slice(0, 80) })} aria-busy={running} className={clsx("flex flex-col", compact ? "gap-1.5" : "gap-2")}>
      <div className="self-end rounded-lg bg-accent-soft px-3 py-1.5 text-sm text-fg">
        <span className="sr-only">{t("you")}: </span>
        <span className="whitespace-pre-wrap break-words">{turn.question}</span>
      </div>
      <ToolsLine tools={turn.tools} running={running} />
      {turn.status === "sending" && turn.tools.length === 0 && <p className="text-xs text-fg-muted">{t("thinking")}</p>}
      <Segments segments={turn.segments} citations={turn.citations} conversation={conversation} />
      {turn.problem && <Problem problem={turn.problem} />}
      {turn.status === "cancelled" && <p className="text-xs text-fg-muted">{t("stopped")}</p>}
      {turn.stop && STOP_NOTES[turn.stop] && <p className="text-xs text-warn">{t(STOP_NOTES[turn.stop]!)}</p>}
      {turn.status === "failed" && !turn.problem && <p className="text-xs text-bad">{t("problemFailed")}</p>}
      <Sources citations={turn.citations} />
      {!turn.live && turn.id && conversation && turn.status === "finished" && (
        <Feedback value={turn.feedback} busy={rate.isPending} onRate={(rating, reason) => rate.mutate({ turn: turn.id!, rating, reason })} />
      )}
    </article>
  );
}

/** The person's switch for the page's context: what is shared, and × to leave it out. */
function ContextChip({ page, ctx, shared, onShared }: { page: AssistantPanelProps["page"]; ctx: AssistantPageContext | null; shared: boolean; onShared: (v: boolean) => void }) {
  const t = useT(assistantMessages);
  if (!page) return null;
  const parts = chipParts(page.appName, ctx, { event: (v) => t("chipEvent", { event: v }), channels: (n) => t("chipChannels", { count: n }), stations: (n) => t("chipStations", { count: n }), window: t("chipWindow") });
  if (!shared) {
    return (
      <div className="flex items-center gap-2 text-xs text-fg-muted">
        <span>{t("contextLeftOut")}</span>
        <button type="button" onClick={() => onShared(true)} className="rounded px-1 font-medium text-link hover:underline focus-visible:outline-2 focus-visible:outline-accent">
          {t("contextShare")}
        </button>
      </div>
    );
  }
  return (
    <div className="flex min-w-0 items-center gap-1 self-start rounded-md border border-line bg-surface-2 py-0.5 ps-2 pe-0.5 text-xs text-fg" title={t("contextHint")}>
      <Eye aria-hidden className="size-3.5 shrink-0 text-fg-muted" />
      <span className="sr-only">{t("contextShared")}: </span>
      <span className="min-w-0 truncate">{parts.join(" · ")}</span>
      <button
        type="button"
        onClick={() => onShared(false)}
        aria-label={t("contextRemove")}
        title={t("contextRemove")}
        className="flex size-6 shrink-0 items-center justify-center rounded text-fg-muted hover:bg-surface hover:text-fg focus-visible:outline-2 focus-visible:outline-accent"
      >
        <X aria-hidden className="size-3.5" />
      </button>
    </div>
  );
}

/**
 * A conversation: its turns, the answer streaming in, the page's context and the composer. Used in the shell's
 * panel (compact, with the page's context) and on the assistant's own page.
 */
export function Chat({
  conversation,
  onConversation,
  page = null,
  pageContext = null,
  compact = false,
  app,
}: {
  conversation: string | null;
  onConversation: (id: string) => void;
  page?: AssistantPanelProps["page"];
  pageContext?: AssistantPageContext | null;
  compact?: boolean;
  /** The app a new conversation is started from. */
  app?: string;
}) {
  const t = useT(assistantMessages);
  const qc = useQueryClient();
  const status = useStatus();
  const detail = useConversation(conversation);
  const live = useLiveTurn(conversation);
  const [text, setText] = useState("");
  const [shared, setShared] = useState(true);
  const [includeView, setIncludeView] = useState(false);
  const [deep, setDeep] = useState(false);
  const [viewFailed, setViewFailed] = useState(false);
  const viewOffered = useAssistantSnapshotOffered();
  const [startProblem, setStartProblem] = useState<LiveTurn["problem"] | null>(null);
  const [starting, setStarting] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const announce = useAnnouncer(live);
  const running = isRunning(live) || starting;
  const turns = mergeTurns(detail.data?.turns ?? [], live);
  const lastKey = turns.length ? `${turns.length}:${JSON.stringify(turns[turns.length - 1]!.segments).length}:${turns[turns.length - 1]!.tools.length}` : "";

  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [lastKey]);

  // A view is sent only at the person's request, when the site's policy and the provider allow images.
  const canIncludeView = !!status.data?.images && viewOffered && shared;

  const send = async () => {
    const q = text.trim();
    if (!q || running) return;
    setStartProblem(null);
    setText("");
    setStarting(true);
    setViewFailed(false);
    pinned.current = true;
    let images: TurnImage[] | undefined;
    if (includeView && canIncludeView) {
      const png = await takeAssistantSnapshot()
        .then((b) => (b ? pngImage(b) : null))
        .catch(() => null);
      if (png) images = [png];
      else setViewFailed(true);
      setIncludeView(false);
    }
    const problem = await ask({ qc, conversation, text: q, context: shared ? toPageContext(page, pageContext) : undefined, deep, images, app, onConversation }).finally(() => setStarting(false));
    if (problem) {
      setStartProblem(problem);
      setText(q);
    }
  };

  if (status.isPending) return <Loading label={t("loading")} />;
  if (status.isError) {
    const e = status.error;
    const kind = e instanceof ApiError ? problemKind(e) : null;
    if (kind === "forbidden") return <EmptyState headingLevel={compact ? 3 : 2} icon={Sparkles} title={t("noAccess")} description={t("noAccessHint")} />;
    if (kind === "off") return <Off compact={compact} />;
    if (kind === "iam") return <ErrorState error={new Error(t("problemIam"))} onRetry={() => status.refetch()} />;
    return <ErrorState error={e} onRetry={() => status.refetch()} />;
  }
  if (status.data.mode === "off") return <Off compact={compact} />;

  const capped = status.data.allowance.site_capped;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget;
          pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
        }}
        className={clsx("min-h-0 flex-1 overflow-y-auto", compact ? "px-3 py-2" : "px-4 py-3")}
      >
        {detail.isError ? (
          <ErrorState error={detail.error} onRetry={() => detail.refetch()} />
        ) : conversation && detail.isPending && !live ? (
          <Loading label={t("loading")} />
        ) : turns.length === 0 ? (
          <div className="flex flex-col gap-2 py-4 text-sm text-fg-muted">
            <p className="font-medium text-fg">{t("emptyChat")}</p>
            <p>{t("emptyChatHint")}</p>
          </div>
        ) : (
          <div className={clsx("flex flex-col", compact ? "gap-4" : "gap-5")}>
            {turns.map((turn) => (
              <TurnView key={turn.key} turn={turn} conversation={conversation} compact={compact} />
            ))}
          </div>
        )}
      </div>
      <div aria-live="polite" className="sr-only">
        {announce}
      </div>
      <form
        className={clsx("flex flex-col gap-1.5 border-t border-line", compact ? "px-3 py-2" : "px-4 py-3")}
        onSubmit={(e) => {
          e.preventDefault();
          void send();
        }}
      >
        {startProblem && <Problem problem={startProblem} />}
        {status.data.mode === "replay" && (
          <span className="self-start">
            <Badge tone="warn">{t("testMode")}</Badge>
          </span>
        )}
        {capped && (
          <Alert type="warning" announce={false}>
            {t("siteCapped")}
          </Alert>
        )}
        <ContextChip page={page} ctx={pageContext} shared={shared} onShared={setShared} />
        {viewFailed && <p className="text-xs text-warn">{t("includeViewFailed")}</p>}
        <div className="flex flex-wrap items-center gap-x-3">
          {canIncludeView && (
            <span title={t("includeViewHelp")}>
              <Checkbox size="xs" checked={includeView} onChange={setIncludeView}>
                {t("includeView")}
              </Checkbox>
            </span>
          )}
          <span title={t("deepAnalysisHelp")}>
            <Checkbox size="xs" checked={deep} onChange={setDeep}>
              {t("deepAnalysis")}
            </Checkbox>
          </span>
        </div>
        <div className="flex items-end gap-2">
          <textarea
            data-autofocus
            aria-label={t("composerLabel")}
            placeholder={t("composerPlaceholder")}
            value={text}
            maxLength={8000}
            rows={compact ? 2 : 3}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void send();
              }
            }}
            className="min-h-0 flex-1 resize-none rounded-md border border-line bg-surface px-2.5 py-1.5 text-sm text-fg placeholder:text-fg-subtle focus-visible:outline-2 focus-visible:outline-accent"
          />
          {running ? (
            <Button type="button" variant="secondary" size="sm" onClick={() => conversation && cancel(conversation)} aria-label={t("stop")} title={t("stop")}>
              <Square aria-hidden className="size-3.5" />
              <span className={clsx(compact && "sr-only")}>{t("stop")}</span>
            </Button>
          ) : (
            <Button type="submit" variant="primary" size="sm" disabled={!text.trim()} aria-label={t("send")} title={t("sendHint")}>
              <ArrowUp aria-hidden className="size-4" />
              <span className={clsx(compact && "sr-only")}>{t("send")}</span>
            </Button>
          )}
        </div>
        <p className="text-xs text-fg-subtle">{t("readOnlyNote")}</p>
      </form>
    </div>
  );
}

function Off({ compact }: { compact: boolean }) {
  const t = useT(assistantMessages);
  return (
    <div className="p-3">
      <EmptyState
        headingLevel={compact ? 3 : 2}
        icon={PowerOff}
        title={t("offTitle")}
        description={t("offHint")}
        action={
          <Link to="/assistant/settings" className="text-sm font-medium text-link hover:underline">
            {t("offSettings")}
          </Link>
        }
      />
    </div>
  );
}
