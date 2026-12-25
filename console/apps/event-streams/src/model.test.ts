import { describe, expect, it } from "vitest";
import type { ConsumerGroup, ConsumerTopic, EventStreams, StreamTopic } from "@openkaldera/sdk";
import { consumerState, flow, groupState, retentionParts, topicState, totalRate, verdict } from "./model";

const topic = (name: string, over: Partial<StreamTopic> = {}): StreamTopic => ({
  name,
  partitions: 12,
  replication_factor: 3,
  under_replicated: 0,
  offline: 0,
  retention_ms: 604800000,
  retention_bytes: -1,
  cleanup_policy: "delete",
  retained: 1000,
  written: 5000,
  rate: 10,
  series: [],
  ...over,
});
const consumer = (over: Partial<ConsumerTopic> = {}): ConsumerTopic => ({ topic: "waveform.mseed.v1", lag: 0, lag_seconds: 0, rate: 10, uncommitted: 0, expired: 0, series: [], ...over });
const group = (id: string, over: Partial<ConsumerGroup> = {}, c: ConsumerTopic = consumer()): ConsumerGroup => ({ id, state: "Stable", members: 1, topics: [c], ...over });
const view = (over: Partial<EventStreams> = {}): EventStreams => ({
  configured: true,
  at: "2026-11-28T10:00:00Z",
  checked_at: "2026-11-28T10:00:00Z",
  error: null,
  interval_seconds: 15,
  brokers: [{ id: 1, host: "kafka-0", controller: true }],
  topics: [topic("waveform.mseed.v1"), topic("event.catalog.v1", { rate: 0 })],
  groups: [group("wavearchive")],
  ...over,
});

describe("topic state", () => {
  it("stops on partitions without a leader, is late on missing replicas", () => {
    expect(topicState(topic("x", { offline: 1, under_replicated: 2 }))).toEqual({ status: "stopped", issue: "offline" });
    expect(topicState(topic("x", { under_replicated: 2 }))).toEqual({ status: "late", issue: "underReplicated" });
  });

  it("treats silence as a fault only on continuous topics, and dead letters being written as one", () => {
    expect(topicState(topic("waveform.mseed.v1", { rate: 0 }))).toEqual({ status: "late", issue: "silent" });
    expect(topicState(topic("event.catalog.v1", { rate: 0 }))).toEqual({ status: "ok", issue: null });
    expect(topicState(topic("waveform.deadletter.v1", { rate: 0.2 }))).toEqual({ status: "late", issue: "rejecting" });
    expect(topicState(topic("waveform.mseed.v1", { rate: null }))).toEqual({ status: "unknown", issue: null });
  });
});

describe("consumer state", () => {
  it("is ok when caught up or a little behind, late past a minute", () => {
    expect(consumerState(group("qc"), consumer({ lag: 74, lag_seconds: 2 }))).toEqual({ status: "ok", issue: null });
    expect(consumerState(group("qc"), consumer({ lag: 9000, lag_seconds: 900 }))).toEqual({ status: "late", issue: "behind" });
  });

  it("is stopped when nothing is committed while messages wait, or no member is connected", () => {
    expect(consumerState(group("qc"), consumer({ lag: 500, lag_seconds: 50, rate: 0 }))).toEqual({ status: "stopped", issue: "stalled" });
    expect(consumerState(group("qc", { members: 0, state: "Empty" }), consumer())).toEqual({ status: "stopped", issue: "noMembers" });
    // A group the platform does not own may be left over from an old tool: idle, not failing.
    expect(consumerState(group("old-notebook", { members: 0 }), consumer())).toEqual({ status: "unknown", issue: "noMembers" });
  });

  it("is catching up when messages wait on a topic no longer written", () => {
    expect(consumerState(group("projector"), consumer({ lag: 40, lag_seconds: null, rate: 3 }))).toEqual({ status: "late", issue: "catchingUp" });
    expect(consumerState(group("projector"), consumer({ rate: null }))).toEqual({ status: "unknown", issue: null });
  });

  it("takes a group's worst topic", () => {
    const g: ConsumerGroup = { id: "projector", state: "Stable", members: 1, topics: [consumer(), consumer({ topic: "telemetry.v1", lag: 9, lag_seconds: 120 })] };
    expect(groupState(g)).toBe("late");
  });
});

describe("verdict", () => {
  it("says when Kafka is not configured, unreachable, or the reading is stale", () => {
    expect(verdict(view({ configured: false }))).toEqual({ kind: "notConfigured" });
    expect(verdict(view({ at: null, error: "dial tcp: refused" }))).toEqual({ kind: "unreachable", error: "dial tcp: refused" });
    expect(verdict(view({ at: null }))).toEqual({ kind: "collecting" });
    expect(verdict(view({ error: "timeout" }))).toMatchObject({ kind: "stale", error: "timeout" });
  });

  it("lists problems worst first", () => {
    const v = view({
      topics: [topic("waveform.mseed.v1", { under_replicated: 1 })],
      groups: [group("qc", {}, consumer({ lag: 10, rate: 0 }))],
    });
    const r = verdict(v);
    expect(r.kind).toBe("problems");
    if (r.kind === "problems") expect(r.problems.map((p) => p.issue)).toEqual(["stalled", "underReplicated"]);
    expect(verdict(view())).toEqual({ kind: "ok", consumers: 1, topics: 2 });
  });
});

describe("flow", () => {
  it("links writers to topics and topics to consumers, including readers outside a group", () => {
    const f = flow(view());
    expect(f.nodes.map((n) => n.id)).toEqual(["w:ingest", "w:events", "t:waveform.mseed.v1", "t:event.catalog.v1", "g:wavearchive", "r:seedlink"]);
    expect(f.links).toContainEqual({ from: "t:waveform.mseed.v1", to: "g:wavearchive", topic: "waveform.mseed.v1", group: "wavearchive" });
    expect(f.links).toContainEqual({ from: "t:waveform.mseed.v1", to: "r:seedlink", topic: "waveform.mseed.v1" });
  });
});

it("adds rates without dead letters, and shows retention in whole units", () => {
  expect(totalRate([topic("a", { rate: 2 }), topic("b", { rate: 3 }), topic("waveform.deadletter.v1", { rate: 1 })])).toBe(5);
  expect(totalRate([topic("a", { rate: null })])).toBeNull();
  expect(retentionParts(604800000)).toEqual({ unit: "day", value: 7 });
  expect(retentionParts(-1)).toEqual({ unit: "forever", value: 0 });
  expect(retentionParts(5_400_000)).toEqual({ unit: "minute", value: 90 });
});
