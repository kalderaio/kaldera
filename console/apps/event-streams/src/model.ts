/** Event streams rules: topic purposes, consumer states and the writer → topic → consumer flow. */
import type { ConsumerGroup, ConsumerTopic, EventStreams, StreamTopic } from "@openkaldera/sdk";
import type { Freshness } from "@openkaldera/ui";

/** A consumer more than this far behind is late. */
export const LATE_AFTER_S = 60;

export type TopicRole = "data" | "events" | "deadLetter";
export type KnownTopic = { writer: string; role: TopicRole; continuous?: boolean };

/**
 * The platform's topics (deploy/strimzi/base/topics.yaml) and who writes them. A continuous topic is written all
 * the time while stations send data, so silence there is a fault; event topics are quiet between changes. A
 * dead-letter topic being written means messages are being rejected.
 */
export const KNOWN_TOPICS: Record<string, KnownTopic> = {
  "waveform.mseed.v1": { writer: "ingest", role: "data", continuous: true },
  "telemetry.v1": { writer: "ingest", role: "data", continuous: true },
  "segment.meta.v1": { writer: "ingest", role: "data" },
  "ingest.dlq.v1": { writer: "ingest", role: "deadLetter" },
  "waveform.deadletter.v1": { writer: "ingest", role: "deadLetter" },
  "event.catalog.v1": { writer: "events", role: "events" },
  "alert.activity.v1": { writer: "events", role: "events" },
  "assessment.v1": { writer: "events", role: "events" },
  "resource.events.registry": { writer: "registry", role: "events" },
};

/** Consumer groups of the platform's own services; others are shown by their group id. */
export const KNOWN_GROUPS: Record<string, string> = {
  projector: "projector",
  "projector-segments": "projector",
  wavearchive: "wavearchive",
  qc: "qc",
};

/** Readers that do not join a group, so Kafka keeps no offset or lag for them. */
export const UNGROUPED_READERS: { id: string; topic: string }[] = [{ id: "seedlink", topic: "waveform.mseed.v1" }];

export type TopicIssue = "offline" | "underReplicated" | "silent" | "rejecting" | null;

/** A topic's state: partitions without a leader stop it; missing replicas, silence or dead letters make it late. */
export function topicState(t: StreamTopic): { status: Freshness; issue: TopicIssue } {
  if (t.offline > 0) return { status: "stopped", issue: "offline" };
  if (t.under_replicated > 0) return { status: "late", issue: "underReplicated" };
  const known = KNOWN_TOPICS[t.name];
  if (t.rate === null) return { status: "unknown", issue: null };
  if (known?.continuous && t.rate === 0) return { status: "late", issue: "silent" };
  if (known?.role === "deadLetter" && t.rate > 0) return { status: "late", issue: "rejecting" };
  return { status: "ok", issue: null };
}

export type ConsumerIssue = "noMembers" | "stalled" | "behind" | "catchingUp" | null;

/**
 * A consumer's state on one topic:
 * - no member connected: stopped for the platform's own consumers, unknown (idle) for others, which may be left over;
 * - connected, messages waiting and nothing committed in the last minute: stalled;
 * - more than LATE_AFTER_S behind at the topic's write rate: late;
 * - messages waiting on a topic that is not written any more (no time estimate): catching up, late;
 * - otherwise ok; unknown until two samples give a rate.
 */
export function consumerState(g: ConsumerGroup, c: ConsumerTopic): { status: Freshness; issue: ConsumerIssue } {
  if (g.members === 0) return { status: KNOWN_GROUPS[g.id] ? "stopped" : "unknown", issue: "noMembers" };
  if (c.rate === null) return { status: "unknown", issue: null };
  if (c.lag > 0 && c.rate === 0) return { status: "stopped", issue: "stalled" };
  if (c.lag_seconds !== null && c.lag_seconds > LATE_AFTER_S) return { status: "late", issue: "behind" };
  if (c.lag > 0 && c.lag_seconds === null) return { status: "late", issue: "catchingUp" };
  return { status: "ok", issue: null };
}

const RANK: Record<Freshness, number> = { ok: 0, unknown: 1, late: 2, stopped: 3 };
export const worst = (xs: Freshness[]): Freshness => xs.reduce<Freshness>((a, b) => (RANK[b] > RANK[a] ? b : a), "ok");

/** A consumer's worst state across its topics. */
export function groupState(g: ConsumerGroup): Freshness {
  if (g.topics.length === 0) return g.members === 0 && KNOWN_GROUPS[g.id] ? "stopped" : "unknown";
  return worst(g.topics.map((c) => consumerState(g, c).status));
}

export type Problem =
  | { kind: "topic"; topic: StreamTopic; status: Freshness; issue: Exclude<TopicIssue, null> }
  | { kind: "consumer"; group: ConsumerGroup; consumer: ConsumerTopic; status: Freshness; issue: Exclude<ConsumerIssue, null> };

export type Verdict =
  | { kind: "notConfigured" }
  | { kind: "unreachable"; error: string }
  | { kind: "collecting" }
  | { kind: "stale"; error: string; at: string; problems: Problem[] }
  | { kind: "ok"; consumers: number; topics: number }
  | { kind: "problems"; problems: Problem[] };

/** The page's headline: Kafka not configured or unreachable first, then each problem, worst first. */
export function verdict(v: EventStreams): Verdict {
  if (!v.configured) return { kind: "notConfigured" };
  if (!v.at) return v.error ? { kind: "unreachable", error: v.error } : { kind: "collecting" };
  const problems = problemsOf(v);
  if (v.error) return { kind: "stale", error: v.error, at: v.at, problems };
  if (problems.length === 0) return { kind: "ok", consumers: v.groups.length, topics: v.topics.length };
  return { kind: "problems", problems };
}

export function problemsOf(v: EventStreams): Problem[] {
  const out: Problem[] = [];
  for (const t of v.topics) {
    const s = topicState(t);
    if (s.issue && s.status !== "ok") out.push({ kind: "topic", topic: t, status: s.status, issue: s.issue });
  }
  for (const g of v.groups) {
    for (const c of g.topics) {
      const s = consumerState(g, c);
      // An idle group nobody owns is not a problem to report.
      if (s.issue && (s.status === "late" || s.status === "stopped")) out.push({ kind: "consumer", group: g, consumer: c, status: s.status, issue: s.issue });
    }
  }
  return out.sort((a, b) => RANK[b.status] - RANK[a.status]);
}

/** Messages per second across every topic, skipping dead letters; null until a rate is known. */
export function totalRate(topics: StreamTopic[]): number | null {
  const rated = topics.filter((t) => t.rate !== null && KNOWN_TOPICS[t.name]?.role !== "deadLetter");
  return rated.length === 0 ? null : rated.reduce((s, t) => s + t.rate!, 0);
}

export type FlowNode = { id: string; column: 0 | 1 | 2; kind: "writer" | "topic" | "group" | "reader"; ref: string };
export type FlowLink = { from: string; to: string; topic: string; group?: string };

/**
 * Writers → topics → consumers. Writers come from KNOWN_TOPICS; a topic nobody is known to write has no writer.
 * Readers outside a group are drawn too, so the picture does not suggest the topic has fewer readers than it does.
 */
export function flow(v: EventStreams): { nodes: FlowNode[]; links: FlowLink[] } {
  const nodes: FlowNode[] = [];
  const links: FlowLink[] = [];
  const names = new Set(v.topics.map((t) => t.name));
  const writers = [...new Set(v.topics.map((t) => KNOWN_TOPICS[t.name]?.writer).filter((w): w is string => !!w))];
  for (const w of writers) nodes.push({ id: `w:${w}`, column: 0, kind: "writer", ref: w });
  for (const t of v.topics) {
    nodes.push({ id: `t:${t.name}`, column: 1, kind: "topic", ref: t.name });
    const w = KNOWN_TOPICS[t.name]?.writer;
    if (w) links.push({ from: `w:${w}`, to: `t:${t.name}`, topic: t.name });
  }
  for (const g of v.groups) {
    nodes.push({ id: `g:${g.id}`, column: 2, kind: "group", ref: g.id });
    for (const c of g.topics) if (names.has(c.topic)) links.push({ from: `t:${c.topic}`, to: `g:${g.id}`, topic: c.topic, group: g.id });
  }
  for (const r of UNGROUPED_READERS) {
    if (!names.has(r.topic)) continue;
    nodes.push({ id: `r:${r.id}`, column: 2, kind: "reader", ref: r.id });
    links.push({ from: `t:${r.topic}`, to: `r:${r.id}`, topic: r.topic });
  }
  return { nodes, links };
}

/** A retention in the largest whole unit: 7 days, 36 hours, 90 minutes; "forever" for -1. */
export function retentionParts(ms: number): { unit: "forever" | "unknown" | "day" | "hour" | "minute"; value: number } {
  if (ms < 0) return { unit: "forever", value: 0 };
  if (ms === 0) return { unit: "unknown", value: 0 };
  const min = ms / 60_000;
  if (min >= 1440 && min % 1440 === 0) return { unit: "day", value: min / 1440 };
  if (min >= 60 && min % 60 === 0) return { unit: "hour", value: min / 60 };
  return { unit: "minute", value: Math.round(min) };
}
