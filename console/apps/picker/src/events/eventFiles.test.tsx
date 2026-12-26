/** The event page's cameras and files against stubbed services. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router";
import { cleanup, createEvent, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ShellContext, type ShellContextValue } from "@openkaldera/app-sdk";
import { setToken, type BufferStation, type Clip } from "@openkaldera/sdk";
import { eventSchema } from "../api";
import { EventCameras } from "./EventCameras";
import { EventFiles } from "./EventFiles";
import { clipSpan, gettable, offsetText, pictureSpan, volcanoStreams } from "./cameraTimes";

const START = Date.parse("2026-12-05T12:00:00Z");
const iso = (t: number) => new Date(t).toISOString();
const STILL = "FDSN:XX_ST01_CM_Y_I_V";
const VIDEO = "FDSN:XX_ST01_CV_Y_V_V";
const event = eventSchema.parse({
  id: "ev-1", volcano: "volcano1", time: iso(START), duration_s: 20, type: "VTA", evaluation_mode: "manual", evaluation_status: "reviewed",
  created_at: iso(START), updated_at: iso(START), version: 1,
});
const stream = (sid: string, station: string, kind: string) => ({ sid, network: "XX", station, kind, format: kind === "image" ? "jpeg" : "mp4", segment_seconds: 60, sensor: "", files: 1, bytes: 1, files_24h: 1, bytes_24h: 1 });
const clip = (over: Partial<Clip> = {}) =>
  ({ id: "c-1", sid: VIDEO, station_id: "ST01", from: iso(START - 60_000), to: iso(START + 120_000), reason: "event", ref: "ev-1", title: "", keep: false, requested_by: "", requested_at: iso(START), state: "done", state_reason: "", files: 1, sent: 1, bytes: 1, detail: "", updated_at: null, ...over }) as Clip;
const file = { id: "f-1", kind: "photo", filename: "rim.jpg", content_type: "image/jpeg", size: 1000, sha256: "s1", metadata_stripped: true, uploaded: iso(START), uploader: "ana", removable: false, camera: "" };

let files: unknown[];
let canAdd: boolean;
let clips: Clip[];
let calls: { method: string; url: URL; body: unknown }[];

const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json" } });
const buffer: BufferStation = { station_id: "ST01", online: true, last_seen: null, recordings: [{ sid: VIDEO, source: "agent", oldest: null, newest: null, files: 1, bytes: 1, spans: [{ from: iso(START - 3600_000), to: iso(START + 3600_000) }], state: "recording", detail: "" }] };

beforeEach(() => {
  setToken("test-token");
  files = [];
  canAdd = true;
  clips = [];
  calls = [];
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:x", revokeObjectURL: () => {} }));
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string, init?: RequestInit) => {
      const url = new URL(input, "http://test");
      const method = init?.method ?? "GET";
      calls.push({ method, url, body: init?.body });
      const p = url.pathname;
      if (p.endsWith("/events/ev-1/files") && method === "POST") {
        const f = { ...file, id: `f-${files.length + 2}`, filename: url.searchParams.get("filename"), camera: url.searchParams.get("camera") ?? "", captured_at: url.searchParams.get("captured_at") };
        files.push(f);
        return json(f, 201);
      }
      if (p.endsWith("/events/ev-1/files")) return json({ files, can_add: canAdd });
      if (p === "/api/data/v1/segments/streams") return json({ streams: [stream(STILL, "ST01", "image"), stream(VIDEO, "ST01", "video"), stream("FDSN:XX_FAR1_CM_Y_I_V", "FAR1", "image")] });
      if (p === "/api/data/v1/segments/content") return new Response(new Blob(["x"]));
      if (p === "/api/data/v1/segments") {
        const from = Date.parse(url.searchParams.get("from")!);
        const to = Date.parse(url.searchParams.get("to")!);
        const sid = url.searchParams.get("sid");
        const all = sid === STILL ? [-2, -1, 0, 1, 2].map((i) => START + 5000 + i * 60_000).filter((t) => t >= from && t < to) : [];
        if (url.searchParams.get("order") === "desc") all.reverse();
        return json({ segments: all.map((t) => ({ sid, start: iso(t), end: iso(t + 60_000), format: "jpeg", size: 1, sha256: `h${t}` })).slice(0, Number(url.searchParams.get("limit"))), more: false });
      }
      if (p === "/api/live/v1/recordings/clips" && method === "GET") return json({ clips });
      if (p === "/api/live/v1/recordings/clips") return json(clip({ state: "queued" }), 201);
      if (p === "/api/live/v1/recordings/clips/c-1/keep") return json((clips = [clip({ keep: true })])[0]);
      if (p === "/api/live/v1/recordings/buffers") return json({ stations: [buffer] });
      if (p === "/api/iam/v1/me/permissions")
        return json({ results: url.searchParams.getAll("resource").flatMap((resource) => url.searchParams.getAll("permission").map((permission) => ({ resource, permission, allowed: true }))) });
      return json({ error: "not found" }, 404);
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function show(node: ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const shell = { notify: vi.fn() } as unknown as ShellContextValue;
  return render(
    <QueryClientProvider client={qc}>
      <ShellContext.Provider value={shell}>
        <MemoryRouter>{node}</MemoryRouter>
      </ShellContext.Provider>
    </QueryClientProvider>,
  );
}
const posts = () => calls.filter((c) => c.method === "POST" && c.url.pathname.endsWith("/files"));

describe("event files", () => {
  it("uploads dropped and pasted files, and refuses a video before sending it", async () => {
    show(<EventFiles event={event} />);
    const title = await screen.findByText("No photos or documents yet");
    const photo = new File(["x"], "rim.jpg", { type: "image/jpeg" });
    const video = new File(["x"], "rim.mp4", { type: "video/mp4" });
    fireEvent.drop(title, { dataTransfer: { types: ["Files"], files: [photo, video] } });
    await screen.findByText("Not accepted. Use JPEG, PNG, PDF, TXT or CSV.");
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]!.url.searchParams.get("filename")).toBe("rim.jpg");
    await screen.findByRole("button", { name: "Open rim.jpg" });

    const paste = createEvent.paste(document.body, { clipboardData: { files: [new File(["x"], "image.png", { type: "image/png" })] } });
    fireEvent(document.body, paste);
    await waitFor(() => expect(posts()).toHaveLength(2));
  });

  it("offers delete only on the files the reader may remove", async () => {
    files = [file, { ...file, id: "f-2", filename: "mine.jpg", removable: true, uploaded: iso(START - 1000) }];
    show(<EventFiles event={event} />);
    fireEvent.click(await screen.findByRole("button", { name: "Open rim.jpg" }));
    await screen.findByRole("dialog");
    expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(screen.getByRole("button", { name: "Delete" })).toBeTruthy();
  });

  it("shows nothing to a reader of an event without files", async () => {
    canAdd = false;
    const { container } = show(<EventFiles event={event} />);
    await waitFor(() => expect(calls.some((c) => c.url.pathname.endsWith("/files"))).toBe(true));
    await new Promise((r) => setTimeout(r, 20));
    expect(container.textContent).toBe("");
  });
});

describe("event cameras", () => {
  it("opens the picture nearest the event and saves it with its camera and time", async () => {
    show(<EventCameras event={event} timeZone="UTC" title="VT" />);
    fireEvent.click(await screen.findByRole("button", { name: "Save to event" }));
    await screen.findByText("Saved with the event");
    const q = posts()[0]!.url.searchParams;
    expect([q.get("camera"), q.get("captured_at"), q.get("filename")]).toEqual([STILL, iso(START + 5000), "ST01-2026-12-05-12-00-05.jpg"]);
    fireEvent.click(screen.getByRole("button", { name: "Later capture" }));
    expect(await screen.findByRole("button", { name: "Save to event" })).toBeTruthy();
  });

  it("gives the times of the event to the clip search", async () => {
    show(<EventCameras event={event} timeZone="UTC" title="VT" />);
    await waitFor(() => expect(calls.some((c) => c.url.pathname.endsWith("/clips"))).toBe(true));
    const q = calls.find((c) => c.url.pathname.endsWith("/clips"))!.url.searchParams;
    expect([q.get("from"), q.get("to")]).toEqual([event.time, iso(START + 20_000)]);
  });

  it("asks for the video a station still holds, kept", async () => {
    show(<EventCameras event={event} timeZone="UTC" title="VT" />);
    fireEvent.click(await screen.findByRole("button", { name: /^Get video from ST01/ }));
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.url.pathname.endsWith("/clips"))).toBe(true));
    const body = JSON.parse(String(calls.find((c) => c.method === "POST")!.body));
    expect(body).toEqual({ sid: VIDEO, from: iso(START - 60_000), to: iso(START + 260_000), keep: true, note: "VT" });
  });

  it("keeps a clip", async () => {
    clips = [clip()];
    show(<EventCameras event={event} timeZone="UTC" title="VT" />);
    fireEvent.click(await screen.findByRole("button", { name: /^Keep the clip of ST01/, pressed: false }));
    expect(await screen.findByRole("button", { name: /^Keep the clip of ST01/, pressed: true })).toBeTruthy();
  });
});

describe("camera times", () => {
  it("leaves room for two pictures of a slow camera, within limits", () => {
    expect(pictureSpan(START, 20, { segment_seconds: 30 })).toEqual({ from: START - 300_000, to: START + 320_000 });
    expect(pictureSpan(START, 0, { segment_seconds: 600 }).from).toBe(START - 1_200_000);
    expect(pictureSpan(START, 0, { segment_seconds: 86_400 }).from).toBe(START - 7_200_000);
  });

  it("asks for at most an hour of video", () => {
    expect(clipSpan(START, 20)).toEqual({ from: START - 60_000, to: START + 260_000 });
    const long = clipSpan(START, 7200);
    expect(long.to - long.from).toBe(3600_000);
  });

  it("keeps to the stations that watch the volcano, once they are known", () => {
    const all = [{ station: "ST01" }, { station: "FAR1" }];
    const sites = [{ kind: "station", code: "ST01", monitors: ["volcano1"] }, { kind: "station", code: "FAR1", monitors: ["volcano2"] }];
    expect(volcanoStreams(all, sites, "volcano1")).toEqual([{ station: "ST01" }]);
    expect(volcanoStreams(all, undefined, "volcano1")).toEqual(all);
  });

  it("offers video only where the buffer holds the event and no clip covers it", () => {
    expect(gettable([buffer], [], [VIDEO], START)).toEqual([VIDEO]);
    expect(gettable([buffer], [clip()], [VIDEO], START)).toEqual([]);
    expect(gettable([buffer], [clip({ state: "failed" })], [VIDEO], START)).toEqual([VIDEO]);
    expect(gettable([buffer], [], [VIDEO], START - 7_200_000)).toEqual([]);
    expect(gettable([{ ...buffer, online: false }], [], [VIDEO], START)).toEqual([]);
  });

  it("writes offsets", () => {
    expect([offsetText(0), offsetText(-400), offsetText(-65_000), offsetText(3_725_000)]).toEqual(["+0:00", "+0:00", "−1:05", "+1:02:05"]);
  });
});
