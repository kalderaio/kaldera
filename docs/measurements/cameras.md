# Cameras

Fixed visible and thermal cameras (CCTV) reach the platform three ways: stills, sent by the station agent as segment
streams; video, recorded at the station into a rolling buffer from which only requested clips are uploaded; and live
video, played through a relay and never stored. The Cameras app (`console/apps/cameras`) shows all three. A camera needs no service of its own for stills: it is an inventory stream and an
agent collector.

## Stills and clips

The inventory declares each camera as an `image` stream (format `jpeg` or `png`) or a `video` stream (`mp4`). The
stream's `segment_seconds` is the camera's interval, and its `sensor` is the name the console shows. Ingest, storage
and the index are those of every segment stream: content-addressed bytes and one `segment.meta.v1` record per file.

The agent's segment collectors (`AGENT_SEGMENTS`, `edge/internal/segments`) have two camera modes:
- **Snapshot.** `"snapshot": {"url", "every", "username", "password", "max_spool"}` fetches the camera's snapshot URL
  at a fixed interval (default 1 minute, starting on a whole interval so cameras line up). Each frame is named by its
  UTC time and spooled until the platform has stored it. While the link is down the spool keeps up to `max_spool`
  bytes (1 GiB by default), dropping the oldest first.
- **Clips.** `"patterns": ["*.mp4"]` uploads the files the camera's own recorder writes into a folder. A clip's time
  comes from its name (`"timing": "name"`: `20261129T101500Z`, `20261129_101500` or Unix seconds) or from its last
  write (`"timing": "mtime"`, taken as the clip's end).

The agent strips EXIF, XMP, IPTC and comments from each still without re-encoding it, so GPS tags never leave the
station.

The data API serves them; read access is per station, as for every stream:
- `GET /v1/segments/streams?kind=image,video`: the streams the caller may read, each with its newest and first file
  and its file and byte counts, in total and in the last 24 hours;
- `GET /v1/segments` with up to 50 `sid`s, `order=desc` and `limit`, so a gallery pages newest first across cameras;
- `GET /v1/segments/histogram` (files and bytes per bucket) and `GET /v1/segments/usage` (totals over a window,
  optionally per bucket);
- `GET /v1/segments/content`: the still or clip inline, with Range support so a video can seek, sandboxed
  (`Content-Security-Policy: sandbox`, `nosniff`). `thumb=1` returns a 480-pixel JPEG preview of a still, made on
  first request (four at a time) and kept under `thumbs/` in the segment store, where it can be made again if lost.
  Every backend answers Range requests (one ranged read of the object store per seek), so a long clip seeks.

## Live video

MediaMTX runs as `live-relay` at the observatory, where it can reach the cameras. Each feed is a relay path
`live/<id>` whose source is the camera's stream (RTSP, RTSPS, RTMP, SRT or HLS). Browsers play over WebRTC (WHEP),
usually under a second behind: signalling goes through the console (`/api/live-relay/`), and the video goes directly
to the relay's port 8189 (UDP, falling back to TCP). The relay pulls a camera only while someone watches, so the
camera's link carries one stream however many people watch. A feed marked warm is pulled all the time, up to
`warm_per_site` per place (default 2); a warm feed without a picture for `offline_warn_minutes` (default 10) is a
health incident. `page_sessions` (default 6) caps the video sessions one console page holds, so a large grid cannot
flood a radio link.

The `live` service (`platform/cmd/live`, :8096) keeps the feeds in PostgreSQL (`LIVE_DATABASE_URL`; a file in
development):
- a feed has its place (any place in the registry), optionally the camera asset there, a name, an ID, the stream
  address (and an optional lower-resolution substream), a user name and password, and the RTSP transport;
- the password is sealed with AES-256-GCM under `LIVE_SECRET_KEY` and can be set or removed but never read back.
  Losing the key means entering the passwords again;
- the stream address may name internal hosts, so only those who manage the feed see it, and it may not contain credentials;
- after every change, and every minute so a restarted relay recovers, the service writes the feeds into the relay
  through its control API (`LIVE_RELAY_API`). A path whose settings did not change is not rewritten, so its viewers
  are not cut off. Paths outside `live/` are left alone.

The relay asks the service about every action (MediaMTX `authMethod: http`, with `LIVE_HOOK_KEY`). Watching needs a
session token in the WHEP request and `live.feeds.watch` on the feed; a feed at a place whose location is restricted
also needs `live.feeds.watchRestricted` on the place. Feeds a viewer may not see are left out of the list, so a
feed's name does not reveal a restricted place. The relay's own account may do anything; everything else, including
publishing to a feed's path, is refused.

Live video is not recorded by the relay. What a camera saw is in its stills and in the station's recording buffer.

## Recording at the station

A dozen continuous HD streams are 250–500 GB a day, more than the field links carry, so video stays where it is
recorded. The agent's recordings (`AGENT_RECORDINGS`, `edge/internal/recorder`) are a JSON list, one per camera:

```json
[{"sid": "FDSN:XX_STN02_CM_V_V_V", "dir": "/var/lib/kaldera/rec/crater",
  "record": {"url": "rtsp://10.0.0.21/stream1", "username": "viewer", "password_file": "/etc/kaldera/cam1.pw",
             "transport": "tcp", "segment": "60s"},
  "keep": "168h", "max_bytes": 200000000000}]
```

- **The agent records** when `record` is set: ffmpeg (`AGENT_FFMPEG`) copies the stream without re-encoding into one
  MP4 per segment, named by its UTC start. The agent restarts it with a backoff, reports it failed after repeated quick
  exits or when no file is written for three segments, and prunes the folder to `keep` and `max_bytes`, oldest first.
- **An NVR records** when `record` is absent: the agent only indexes the recorder's folder (`patterns`, `timing` name or
  mtime, `period`) and never deletes there. File names are read as UTC.

Every heartbeat carries each buffer's index: oldest and newest file, files, bytes, the covered spans (at most 50, the
oldest gaps merged first) and the recorder's state. The live service shows them (`GET /v1/recordings/buffers`).

## Clips

A clip is a window of one camera's buffer, uploaded as the buffer's files that overlap it (segment stream files, so
stored, indexed and served as above). Clips are requested two ways:
- **Trigger rules** (`PUT /v1/recordings/rules`, edited in the console): per volcano, the cameras, the source (seismic
  catalogue events, filtered by type and magnitude; or alarms, filtered by source and severity), seconds before and
  after (after the event's duration), and whether the clips are kept. An alarm about a river or a station matches only
  a rule naming its source. The live service polls the events and alarms services every 30 seconds over the last six
  hours; one event or alarm is requested once per camera.
- **By hand**: an analyst or operator asks for any window up to an hour while the buffer still holds it.

The live service sends each station its open clips in its desired state (`PUT /v1/stations/{id}/desired-state/clips`
on the device service), so nothing connects to a station. The agent uploads them one at a time, remembers what it sent
across restarts, keeps a requested window's files past `keep` until the clip finishes, and reports each clip in its
heartbeat: waiting, uploading, done, partial (the buffer held only part), missing (aged out or never recorded) or
failed. A clip not finished seven days after its window expires.

## Bandwidth

Video uploads (clips, and collectors of `video/*` files) share one token bucket at `AGENT_VIDEO_RATE` (default
1 Mbit/s) and pause while the agent's own readings are backed up (more than 256 KiB waiting) or while any status URL in
`AGENT_YIELD_TO` (the office gateway's `/v1/status`) reports more than 256 KiB of waveforms waiting. Stills, RINEX and
readings are never throttled. The gateway carries no video.

## Retention

Each stored camera file has a class: **still** (image streams), **clip** (video), or **event** (any file overlapping a
kept clip's window: event-linked, or pinned by an operator). Each class moves to the cold tier after `cold_after_days`
and is deleted after `delete_after_days` (0 is never; event-linked files are never deleted).
- **Defaults** are the site's file (`LIVE_RETENTION_FILE`, the overlay's `camera-retention` ConfigMap), read at start:
  ```json
  {"classes": {"still": {"cold_after_days": 90, "delete_after_days": 1825},
               "clip": {"cold_after_days": 7, "delete_after_days": 30},
               "event": {"cold_after_days": 365, "delete_after_days": 0}},
   "delete_delay_days": 7, "capacity_bytes": 0}
  ```
  `capacity_bytes` is what the storage projection plans against when the segment store does not report a disk.
- **Per-stream overrides** are in the live service's database, changed by operators in the console without a restart
  (`PUT /v1/recordings/retention/{sid}`).
- **The cold tier** is a second bucket (`SEGMENTS_COLD_BUCKET`) or folder (`SEGMENTS_COLD_DIR`); ingest and the data
  API read from both tiers. A move copies, checks the size, then removes the hot copy.
- **Deletion is delayed and recorded.** An hourly pass (`LIVE_RETENTION_EVERY`; one replica at a time) schedules each
  expired file for deletion after `delete_delay_days`, moving it cold meanwhile. Operators can cancel a pending
  deletion. When it is due, a file a kept clip now covers is kept; any other is deleted from the store and the index.
  Every deletion stays listed (`GET /v1/recordings/deletions`) with its class, size, reason and who decided it.

## In the console

- **Wall:** the newest frame from every camera, refreshed every 15 seconds, problem cameras first. A camera is late
  when its newest frame is older than three intervals plus 90 seconds, and stopped after twelve. One that has never
  sent anything is waiting, not a problem.
- **Camera page:** the newest frame or clip, files and bytes in the last 24 hours and in total, a projection for a
  year, and a day as 24 hour bars coloured by the share of expected frames that arrived.
- **Gallery:** cameras and a window, newest first, grouped by day. The viewer steps with the arrow keys, plays stills
  as a time-lapse and downloads. The search is kept in the address.
- **Storage:** what the cameras store, their share of all storage, a year at the current rate, bytes per day over 30
  days, each camera's share, and a projection of when the segment store fills, with retention levelling it off. The
  Storage app shows camera files under "Station files".
- **Recordings:** each camera's buffer as a band over time (covered spans and gaps), its clip requests on the band and
  in a table with their progress. Analysts and operators request a window by dragging on a band; operators keep clips.
- **An event's page** (Seismic events) shows what the volcano's cameras took around the event: the picture nearest its
  start from each camera, and each camera's pictures from at least five minutes before it to five minutes after.
  "Save to event" copies a picture into the event's files, where retention does not reach it. The clips of that time are
  listed with their Keep button, and a station whose buffer still holds the event can be asked for its video.
- **Retention:** the site's defaults per class, per-camera overrides, the clip trigger rules, and the deletions,
  pending ones cancellable.
- **Live:** feeds grouped by place, each playing only when someone presses Watch live, with its state and viewer
  count. Operators add, edit and remove feeds here. A place's page has a Live cameras tab when it has feeds.

## Running it

`make demo` runs `camsim` (`edge/cmd/camsim`), a simulated crater camera with synthetic visible and thermal frames at
a snapshot URL and a 5-minute time-lapse clip when ffmpeg is installed. ST01's agent takes its stills. With MediaMTX and
ffmpeg, ST01's agent records the simulated live camera into a six-hour buffer and uploads requested clips; otherwise it
uploads the time-lapse clips. `make e2e-camera-recording` checks recording, clip requests, rules and retention against
the demo. With MediaMTX installed (`brew install mediamtx`) the demo also starts the relay, the `live` service and two
simulated live cameras (`camsim -live`) with feeds at ST01 and the Alpha post. The relay's cluster address is in
[deployment](../operations/deployment.md).
