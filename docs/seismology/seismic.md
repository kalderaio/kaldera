# Seismic pipeline: ingest, picking, location, magnitude, classification

Waveforms come in from gateways and station agents, are archived and served over SeedLink and FDSN web services,
and feed the automatic applications in `services/` (detector, mlpicker, locator, magnitude, classifier, rsam,
spectral). Their results go into the events service (`platform/cmd/events`, code in `platform/internal/events`, port
8099), the seismic catalogue. Analysts work in the Seismic events app
(the picker, `console/apps/picker`). The contracts are
`contracts/openapi/events.yaml` and `contracts/openapi/locator.yaml`; the waveform services have their own
(`fdsnws.yaml`, `seedlink.yaml`, `wavearchive.yaml`).

```
 Scream! ─▶ gateway ─┐                                  ┌─▶ wavearchive ─▶ archive ─▶ fdsnws (dataselect, station)
 station agent ──────┼─▶ ingest ─▶ Kafka waveform.mseed.v1 ┤
 rsam, spectral ─────┘   (streams:append)                 └─▶ seedlink (ring) ─▶ detector, mlpicker, console live
 detector, mlpicker ─▶ POST /v1/events ─▶ events ─▶ change stream ─▶ locator, magnitude, classifier ─▶ events
```

## Ingest and waveforms

- **Gateways** (`edge/cmd/gateway`) read Scream! and SeedLink 3.1 servers and upload miniSEED 3 records to ingest
  (`POST /v1/waveforms:upload`). Station agents post observation batches (`POST /v1/batches`).
  `edge/cmd/screamsim` is a Scream! server for development and tests.
  Two gateways (`kaldera-gateway@a` and `@b`) read the same Scream! server as read-only clients, active-active; the
  archive keeps one copy of each record by its identity `(SID, start time, sample count, CRC)`, which also collapses
  retries. A gateway takes live blocks on one TCP connection (port 1567, command `0xf9`) and fetches missing sequence
  numbers on a second (`0xff`); blocks Scream! no longer holds are counted as unrecoverable gaps, never skipped. Each
  block is checked (first difference and RIC) or refused and counted, mapped to its stream and fsynced to the
  gateway's buffer as a miniSEED 3 record; blocks from unmapped streams are kept in a separate buffer until they are
  mapped. Scream!'s port is plaintext and unauthenticated: firewall it to the two gateways.
  The mapping (each source's streams to SIDs), the canary and the link probes are in the registry (`gateways` in the
  network document, `PUT /v1/gateways/{id}/sources/{source}`) and edited on the Gateways page. The device service
  serves them as the gateway's desired state; the gateway polls it every 10 s with the version as ETag, applies a new
  one without a restart, keeps it in its data directory for the next start, and then delivers the blocks it kept
  from streams the new mapping names. Its own file holds only its id, its sources' addresses and local paths. A
  source is one data server of a kind (`scream` or `seedlink`); a source the registry names but the file lacks is
  reported as the `DesiredStateApplied` condition. A SeedLink source reads its stations' 512-byte miniSEED 2.4
  records on one connection and resumes each station after its last stored sequence number; see
  [the gateway](../edge/gateway.md).
- **ingest** (`platform/cmd/ingest`, :8081) writes every record to Kafka `waveform.mseed.v1`, keyed by FDSN source
  id, with acks=all, or dead-letters it. A 200 means it is durable; a failure is a 503 and the sender keeps the data.
  Applications publish derived series with `POST /v1/streams:append`; ingest encodes them as miniSEED 3 on the same
  path, deterministically, so a retry is stored once.
- **wavearchive** (`platform/cmd/wavearchive`, :8087) consumes the topic into the archive (`ARCHIVE_BACKEND` sds, or
  s3 with a ClickHouse index). Offsets are committed only after a batch is durable.
- **seedlink** (`platform/cmd/seedlink`, :18000, health on :8089) keeps a ring of the topic (`RING_WINDOW`, 1 h) and
  serves SeedLink 3 and 4. The plain listener is for the observatory LAN; the TLS listener needs a token.
  `GET /v1/live` feeds the console. Each stream is fed strictly forward in time, so the second gateway's copies and
  late backfill are dropped (backfill reaches clients through the archive). It reads every partition from
  `RING_WINDOW` back, so a restart refills the ring and instances share no state. The TLS listener (18500) needs
  `AUTH JWT <token>` and shows only the stations the token may read. `GET /v1/live?sid=…&backfill=…` (on
  `SEEDLINK_HTTP`, :8089) sends the same records as Server-Sent Events decoded to JSON: 1 to 48 streams, at most
  10 minutes of backfill, `SEEDLINK_LIVE_MAX` feeds per instance (200, then 503), and a client that cannot take an
  event in 30 s is dropped. It is for viewing only: each instance numbers its ring separately, so it has no resume
  across instances.
- **fdsnws** (`platform/cmd/fdsnws`, :8088) serves dataselect and station from the archive and the registry's
  inventory, and forwards `/fdsnws/event/1/` to the events service when `EVENTS_URL` is set. The archive holds
  miniSEED 3, which ObsPy cannot read yet, so dataselect returns miniSEED 2.4 in 512-byte records by default
  (`format=miniseed3` returns the stored records); a rate SEED 2.4 cannot express exactly is refused. Each selection
  may span 31 days and a response 512 MB. Streams the token cannot read are left out. FDSN availability
  (`/fdsnws/availability/1/query` and `/extent`) is answered from the archive index; a span breaks where records are
  more than 1.5 sample periods apart. `GET /v1/export` streams one stream's samples as CSV, miniSEED 2.4 or 3, a day
  at a time; `GET /v1/streams` and `GET /v1/series` (min/max buckets, at most `max_points`) feed charts. For the console's charts
  it also serves two little-endian binary endpoints (`platform/internal/fdsnws/charts.go`, which documents the
  formats): `GET /v1/waveform` (raw samples stitched into contiguous segments, at most 4 000 000 per request) and
  `GET /v1/envelope` (min and max per `bucket_ms`, buckets aligned to the epoch so tiles cache; optional `filter`
  `bp:<lo>:<hi>`, `hp:<f>` or `lp:<f>`, Butterworth order 4, with 30 s read ahead to settle). A window that ended
  more than 10 minutes ago is cacheable for a day.

## The automatic applications

All are Python, built on the platform SDK (`kaldera.runtime`, `kaldera.lease`). Each runs as `service:<name>`
with `KALDERA_TOKEN`, `KALDERA_FDSN_URL` and `KALDERA_EVENTS_URL`, re-reads the volcanoes' settings from
`GET /v1/volcanoes` every 30 to 60 s, and has a health address with `/healthz` and `/readyz`. With several replicas,
`LEADER_LEASE` and `POD_NAME` elect a leader; only the leader posts or writes. Each package's docstring carries the
full rules.

| Service | In | Out | Health (default) |
|---|---|---|---|
| `detector` | SeedLink, vertical channel | `POST /v1/events`: AUTO, automatic, preliminary, P picks (`stalta-v1`) | `DETECTOR_HTTP` :8109 |
| `mlpicker` | SeedLink, three components | P and S picks merged into the same events (`phasenet-<weights>-v1`) | `MLPICKER_HTTP` :8101 |
| `locator` | catalogue change stream, station metadata | `PUT /v1/events/{id}/origin`; HTTP trial API | `LOCATOR_HTTP` :8102 |
| `magnitude` | change stream, dataselect | `PUT /v1/events/{id}/measurements` | `MAGNITUDE_HTTP` :8110 |
| `classifier` | change stream, dataselect | `PUT /v1/events/{id}/classification` | `CLASSIFIER_HTTP` :8106 |
| `rsam` | dataselect, vertical channel | `<NET>.<STA>.RS.UXZ`, 1-minute RSAM | `RSAM_HTTP` :8105 |
| `spectral` | dataselect, vertical channel | `SS.UX0`–`SS.UXF` (SSAM), `FI.UXZ`, `DS.UXZ` (×1000) | `SPECTRAL_HTTP` :8104 |

**Detection.** The detector band-passes each channel (1–15 Hz), runs recursive STA/LTA (1 s / 30 s, on 3.5, off
1.5) and declares an event when `min_stations` stations trigger within 10 s. An event that starts within `merge_s` (15 s) of the last
one's end is joined to it, since rockfalls swell and fade. In a swarm of earthquakes set `split_ratio` to 5 (0, the default, is off), or
events that start in the coda of another are not counted: a burst that many times stronger than the 4 s before it then
starts an event of its own, `min_stations` must trigger within 3 s, and such an event is not joined to the one before it.
Turn it off again when rockfalls or tremor dominate, since it cuts them into pieces. The ML picker runs PhaseNet (SeisBench,
`MLPICKER_WEIGHTS`, weights baked into the image) on 60 s windows every 20 s, CPU only (`MLPICKER_THREADS`). It
keeps P picks with probability at least 0.5 and S at least 0.4; P picks on `min_stations` stations within 10 s make
an event, and each station's first S within 30 s after its P is attached. Both post with the SDK's `post_automatic`,
so an overlapping automatic event (its window ±5 s) is merged, not duplicated: picks with an uncertainty replace the
STA/LTA's, `method` names both detectors, and an analyst's event is never touched. An event
separated by `split_ratio` merges only into one that starts within 5 s (2 s for the detector's own). Neither keeps
state on disk. `--replay START END` runs either over an archived window and prints the events without posting.

**Swarm notices.** The detector suggests when to change `split_ratio`; it never changes it. It counts sudden onsets that the volcano's
stations share within 3 s, whatever the setting is. The count does not depend on `split_ratio`; a rockfall adds
little to it, and a burst of tremor about one.

- **Swarm.** With `split_ratio` off, 20 shared onsets in the last hour raise a low-priority alarm that suggests 5. It
  clears when the hour's count falls to 10 or `split_ratio` is turned on.
- **Swarm over.** With `split_ratio` on, a day in which no hour had more than 10 raises one that suggests 0.

Both link to the volcano's settings. Who is told, and how, follows the alarm rules. The leader sends the notices to the
alarms service at `KALDERA_ALARMS_URL`; without that address the detector sends none. The count is kept in memory, so
it starts again when the detector restarts. The threshold comes from one swarm ([validation](validation.md)).

**Location.** The locator follows `/v1/events/stream?catalogue=*` and locates each event with picks on at least
three stations and four phases. Methods, each writing its own origin:
- `nonlinloc-<model>-v<version>`: NonLinLoc in the volcano's layered model (`location.model`), oct-tree search with
  the EDT likelihood. Travel-time grids are cached under `LOCATOR_DATA` by a hash of model, grid and stations.
  Stations sit at their real elevations. It writes the maximum-likelihood hypocentre, the 1-sigma horizontal ellipse
  and depth uncertainty, each arrival's residual and weight, the RMS and the gap. A solution on the volume's floor
  or rim is not written. A failure is not retried with another method.
- `grid-l2-homogeneous-v1`: a nested grid search in a half-space, when the volcano has no layered model or
  `location.method` is `homogeneous`.
- `growclust-<model>-v<version>`: GrowClust relative relocation, as a batch (`app.py relocate`) or as a relocation
  run queued from the console, for events with a NonLinLoc origin in the current model, paired within
  `max_pair_km` (2). Differential times come from picks, replaced by waveform cross-correlation where it reaches
  `min_cc` (0.7). The absolute origin is kept beside the relocated one. The uncertainty is relative, from bootstrap resamples.

An origin is written for the event version it was computed from; if the event changed, the write is refused (409)
and the newer version is located. NonLinLoc and GrowClust are GPL-3 programs run as separate processes, built by
`make location-tools` (`scripts/tools/build-location-tools.sh`) into `bin/location-tools` (`LOCATOR_TOOLS`).
Other commands: `--event <id>`, `locate`, `corrections` (station delays, applied once `corrections.enabled`).

**Magnitude.** For each created or changed event: response removal to displacement, Amax per stream (a stream with a gap in the
event, or clipped flat, is left out), ML
(`log10(Amax_µm) + c`, and with `ml_distance` also `a·log10(R) + b·R`, R the hypocentral distance in km), Md from coda duration (`a + b·log10(τ) + c·Δ`), and energy (Gutenberg–Richter 1956). The
preferred magnitude is the first of the volcano's `magnitude.order` (default ML, then Md). `MAGNITUDE_BACKFILL`
(24 h) is caught up at start.

**Classification.** The classifier measures SNR, duration, rise, decay, kurtosis, peak and centroid frequency and
Frequency Index per station, and suggests a type: by ordered rules mapped to the volcano's type codes, or by a model
trained on reviewed events (`app.py train`, then `"mode": "model"`). It never sets the type. It waits `lag_s` after
the event so the data is archived. `app.py evaluate` reports agreement with analysts.

**RSAM and spectral.** One value per minute and station, published only when 95 % of the minute is present.
Values are a pure function of the input, so recomputing republishes identical records. A station is processed only
when its output streams are in the stream registry. The console's RSAM graph marks the minutes in which quality control
found the channel clipped ([noise-qc.md](noise-qc.md)); minutes QC did not see live have no mark. State is in `RSAM_STATE` and `SPECTRAL_STATE`. Spectral measures,
from the vertical channel:
- **SSAM:** mean absolute amplitude in log-spaced bands (default 16 from 0.25 to 25 Hz), in counts, lowest band
  first in `UX0`. Read together, the bands are the long-term spectrogram the console draws.
- **Frequency Index:** log10 of mean amplitude in an upper band (default 10–20 Hz) over a lower one (1–2 Hz).
- **DSAR:** median displacement amplitude in 4.5–8 Hz over that in 8–16 Hz, displacement being velocity integrated in
  the frequency domain.

The two ratios do not depend on sensor gain where the response is flat across their bands. Streams carry integers,
so they are stored ×1000 and the stream's metadata states the scale. A band above the channel's Nyquist frequency is
not published, nor a ratio that uses one.

The automatic applications work on `main`, and on any catalogue whose `settings.automatic` lists `measure`,
`locate` or `classify`. The detectors write into `main` only.

## The events service

- **Events** carry type, certainty, evaluation mode (automatic or manual) and status (preliminary, confirmed,
  reviewed, final, rejected), picks, amplitudes, classification and every revision. `AUTO` is the reserved type of
  automatic detections; administrators manage the rest of the type vocabulary. Every edit and delete sends
  `If-Match: <version>`; a stale one is refused with 412 and the current event, which the console shows for merging,
  so two analysts never overwrite each other. Deletes are soft (`POST /v1/events/{id}/restore` undoes one) and every
  change is a revision (`GET /v1/events/{id}/revisions`). Changing an event's time or duration clears its
  measurements until they are made again. A rejected automatic event stays in the catalogue, so the detector's
  performance can be measured.
- **Files:** photos (JPEG, PNG) and documents (PDF, text, CSV) people add to an event
  (`POST /v1/events/{id}/files`, the file as the body), up to 25 MB each and 50 per event. Video is not accepted; the
  cameras' clips are kept with their own switch. A photo loses its location and camera metadata, keeping its
  orientation and the time it was taken (a camera clock without a time zone is read in the volcano's). Whoever may edit
  an event may add to it, a reviewed one too, and remove their own files; a reviewer removes any, with a reason that
  goes into the audit log. A copied or proposed event takes its files along. They are kept in the events database, so
  its backup covers them, and count towards its size: 1,000 photos of 5 MB are 5 GB.
- **Seismicity:** `GET /v1/seismicity` gives counts and energy per day or hour, binned in the volcano's time zone.
- **Origins:** every one is kept, up to `location.max_automatic_origins` automatic ones per event (20 by default). The
  preferred one is the newest manual origin, else the first kind in the volcano's `location.preference` (manual,
  relocated, absolute, homogeneous). A reviewer can choose another (`PUT /v1/events/{id}/preferred-origin`), which stays
  until a new manual origin or an accepted relocation. Writing an origin does not change
  the event's version. An origin uses QuakeML names: depth in km below sea level (negative above it), the horizontal
  error ellipse and depth and time uncertainties, quality (RMS, azimuthal gap, phase and station counts, nearest
  station) and one arrival per pick with its residual, distance, azimuth and weight. When the
  picks change, the locator locates the event again and adds an origin. `GET /v1/hypocenters` returns compact rows for maps and
  sections.
- **Magnitudes:** the magnitude application's, and an analyst's (`PUT /v1/events/{id}/magnitude`), kept side by side.
- **Focal mechanisms:** an analyst's best double couple from P first motions, saved with
  `PUT /v1/events/{id}/mechanism`, stored with the event (`focal_mechanism`), without changing its version.
- **Catalogues:** `main` is the official record. Others are official, research, training or external, with members
  (viewer, analyst, reviewer, owner). Events can be copied in, compared, matched, imported from QuakeML, and proposed
  back to main. Every event belongs to one catalogue and never moves. Only `main` receives the detectors' events and
  feeds alerts, assessments and the FDSN event and QuakeML output; every catalogue query defaults to it. Members are
  users or groups, and their roles are bindings on `catalogue:<id>`. A catalogue's visibility is `members` (the
  default) or `platform` (everyone who signs in reads it). A copy records `derived_from` (catalogue, event, version)
  and evolves on its own; a proposal creates a preliminary event in `main` for official analysts to review.
  `GET /v1/catalogues/{id}/compare` matches events with another catalogue by origin time (default ±2 s) and shared
  stations, and reports events in both or one only, type agreement as a confusion matrix, and pick differences per
  phase: how interns' picks are checked against the official ones.
- **Statistics:** `GET /v1/seismicity/statistics` computes, for one magnitude type at a time: the frequency–magnitude
  distribution in 0.1 bins, Mc by maximum curvature plus 0.2, the b-value by Aki–Utsu maximum likelihood with its
  Shi–Bolt uncertainty and the a-value, the b-value over time in windows of N events (default 100, step 10, each with
  its own Mc), and cumulative energy and Benioff strain per type. Fewer than 50 events at or above Mc gives no b-value
  and states why; a window needs 20.
- **Relocation runs** (`/v1/relocations`): a reviewer queues one; the locator claims it, reports progress and posts
  results; nothing is written until the reviewer accepts. A claim silent for 10 minutes can be taken over.
- **Alerts:** each volcano's `alerts.rules` (`count`, `energy_j` or `magnitude_max` of the rule's types over a
  sliding `window_s`, severity info, warning or critical), evaluated by one replica after each catalogue change and
  every 15 s, with every transition stored and routed by the alert routing settings. Deleted and rejected events do
  not count. An alert fires when the value reaches the threshold and resolves only after staying below it for
  `clear_s` (600 s), so a rate hovering at the threshold does not flap; one alert is open per rule, keeping its peak
  and the events behind it. `GET /v1/alert-rules` gives each rule's current value against its threshold,
  `GET /v1/alerts` the alerts, and `POST /v1/alerts/{id}/acknowledge` records who took one. Alerts never change the
  alert level; only a published assessment does.
- **Alert routing** (the `events.routing` settings document): channels of kind `telegram` (Bot API), `email` (SMTP
  with STARTTLS), `webhook` (the transition as JSON, for a WhatsApp or other bridge) and `slack` (an incoming webhook
  taking `{"text"}`, which Mattermost and Rocket.Chat also accept), with secrets read from files. A route matches by
  volcano, rule, severity and transition (default `firing` and `resolved`); a route with `escalate_after_s` sends
  once when a matching alert is still firing and unacknowledged that long after it started. Messages are short, in
  the configured language, with the value against the threshold and a link to the alert. One replica sends; every
  delivery is recorded in `alert_deliveries`, unique per transition and channel, so a restart neither repeats nor
  loses one. Failures retry with backoff for 30 minutes and then stay `failed`. `GET /v1/alert-routing` shows
  channels (secrets redacted) and routes, `GET /v1/alerts/{id}/deliveries` who was told what, and
  `POST /v1/alert-routing/test` (admin) sends a test message.
- **Assessments:** reports over a period with frozen evidence and a four-eyes workflow; publishing one changes the
  volcano's alert level (I to IV). A report is `daily` (one local day in the volcano's zone), `weekly` (seven) or
  `special` (up to 31 days), with only one daily or weekly report per volcano and period that is not withdrawn. Its
  text (summary, interpretation and recommendations, in Indonesian and English) and its proposed level are written
  by the authors; its snapshot is computed by the service from the catalogue (seismicity per type and bin, totals
  against the previous period, the largest event, automatic events awaiting review, hypocentres, the alerts that
  fired) and frozen on publishing, so a published report shows what its authors saw. The workflow is draft →
  in_review → published → withdrawn, with return to draft; every step sends `If-Match`, is recorded and is published
  to `assessment.v1`. The author cannot publish their own report unless they hold
  `events.assessments.publishOwn` (for one-person observatories), which is recorded (`self_published`). A level change needs an interpretation and recommendations. A published
  report is never edited: a correction is a new report, and withdrawing one does not change the level back.
- **Alert level:** `normal`, `waspada`, `siaga`, `awas`, changed only by publishing an assessment, with its history
  (time, level, previous level, the assessment and who published it) at `GET /v1/activity-levels`. A volcano without
  history has no level until its first published assessment proposes one. The change stream also carries
  `assessment` and `level` messages.
- **Eruptions:** `/v1/eruptions` holds the periods in which a person declared a volcano to be erupting, with every
  step, and `/v1/eruption-notes` the lines written meanwhile (see [../duty/eruption.md](../duty/eruption.md)).
- **Exchange:** FDSN event service and QuakeML (see [standards-exchange.md](standards-exchange.md)).

Postgres tables include `events`, `pick_records`, `event_picks`, `amplitudes`, `origins`, `origin_arrivals`,
`moment_tensors`, `event_revisions`, `event_files`, `catalogues`, `relocation_runs`, `alerts`, `alert_transitions`, `alert_deliveries`, `assessments`,
`activity_levels` and `events_volcano_settings`. Changes are pushed to every replica (LISTEN) and served as
Server-Sent Events on `GET /v1/events/stream`, which the applications follow. With `KAFKA_BROKERS` set, the service
publishes main's changes to `event.catalog.v1` (in order, from an outbox), alert transitions to `alert.activity.v1`
and assessment transitions to `assessment.v1`.

Environment: `EVENTS_ADDR` (:8099), `EVENTS_DATABASE_URL`, `EVENTS_MIGRATE`, `EVENTS_SEED`,
`EVENTS_ROUTING_SEED` and `EVENTS_HAZARDS_SEED` (written on first start only), `SETTINGS_INTERVAL` (5 s), `EVENTS_REGION`,
`EVENTS_QUAKEML_AUTHORITY`, `EVENTS_SECRETS_DIR`, and the `AUTHZ_*` and token settings every service has. The full
list is at the top of `platform/cmd/events/main.go`.

## Picking and locating in the console

The Picker app has the helicorder and seismogram workspace, the event list and event page, seismicity, hypocentres,
classifier agreement, alerts and catalogues. The side dock holds the analyst's tools (`src/picker/dock/panels`, logic
in `src/picker/tools`):
- **Locate** (`tools/locate.ts`, `api/locate.ts`): each P and S pick on or off and weighted, one of the volcano's
  models or `homogeneous`, a free or fixed depth. It calls the locator's `POST /v1/events/{id}/locate`
  (`/api/locator/v1`), which stores nothing. The trial is compared with the preferred and automatic solutions. Saving
  sends it to the events service as a `manual-` origin for the version it was read at; a stale save is refused.
- **Amplitudes and magnitude** (`tools/magnitude.ts`): Wood-Anderson peaks and coda ends per station, station ML and
  Md with residuals, saved as the analyst's magnitude (`reviewMagnitude` in `api/tools.ts`).
- **First motions and mechanism** (`tools/firstMotion.ts`, `tools/mechanism.ts`): P polarities (U, D, X), takeoff
  angles in the volcano's model from the preferred origin, the best double couple drawn as a beachball, saved with
  `reviewMechanism`.
- **Refine picks** (`tools/refine.ts`): picks aligned on reference events by cross-correlation, with the window and
  band from the volcano's similarity settings.
- **Similar events**: neighbours from the similarity service (`useSimilarEvents`, see [similarity.md](similarity.md)).
- **Filter bank** (`tools/filterBank.ts`) and **ZRT rotation** (`tools/rotation.ts`).

The helicorder and seismogram come from `@openkaldera/wavecharts` (`console/packages/wavecharts`, on zrender). A
worker decodes the waveform and envelope responses once and keeps them with min/max pyramids; each view asks it for
one min and one max per pixel column, so drawing cost follows the screen width, not the sample count. Filters
(Butterworth, zero-phase on a loaded window, causal on the live feed) and spectrograms also run in the worker.
Finished envelope rows and waveform windows are kept in the browser's IndexedDB, so a reload draws at once and
fetches only what is missing; fdsnws keeps settled chart responses in memory (`FDSNWS_CHART_CACHE_MB`, 256), so many
analysts on one station cost one archive read.
Helicorder rows are aligned in the volcano's time zone and share one amplitude scale. Seismogram keys: wheel zooms
at the cursor and drag pans, `Shift`+wheel or the up and down arrows change amplitude, `F` fits, `E` shows the first
minute, `Z` zooms to a box, `R` resets amplitude, `P` and `S` place picks, `U`, `D` and `X` set polarity, `Delete`
removes the selected pick.

Relocation on demand is on the Hypocentres page (`src/hypocentres/relocate`): choose events by lasso, range or
similarity family, start a run, then accept or discard it.

The same page shows the hypocentres in 3D (`src/hypocentres/three`; `show=3d` in the address), with the filters, colours
and selection of the map and sections.
- The ground is the twin's elevation model ([twin.md](../analysis/twin.md#volcano)). Without one, the page says so and draws a flat
  level at the summit's height.
- The vertical scale is ×1 unless the reader changes it. The views from above, the south and the east are all but
  parallel, so positions can be read against the axes.
- A slice keeps the events within a chosen distance of a vertical plane and cuts the ground in front of it. The time
  slider shows the events up to a time, or the last part before it.
- The shell around an event is its 1σ uncertainty. It is round sideways when only the longer horizontal axis is known.
- It needs WebGL. Without it the page points to the map and sections. three.js (MIT) is bundled and loads only when
  the view is opened. A frame is drawn only when something changes.

## Settings

Per-volcano settings live in one versioned document per volcano in the events database
(`platform/internal/events/volcano_settings.go`, validated and filled with defaults on save), edited in Settings →
Volcanoes and read by every application from `GET /v1/volcanoes`. See
[../architecture/settings.md](../architecture/settings.md). The seismic blocks:
- `stations`: the volcano's stations (NET.STA) the applications work on;
- `detector`: `enabled`, `channel` (HHZ; for mixed sensors up to four codes in order of preference, such as
  `HHZ,EHZ,BHZ`: each station is heard on the first that sends data), `min_stations` (3), `band_hz` ([1, 15]), `sta_s`, `lta_s`, `trigger_on`,
  `trigger_off`, `merge_s`, `split_ratio` (0, off);
- `mlpicker`: `enabled`, `channels` (HH?), `min_stations` (3);
- `location`: `summit`, `radius_km`, `max_depth_km`, `vp_km_s`, `vp_vs`, `method`, `model` (named, versioned
  layers; change `version` when layers change), `models`, `search`, `corrections`, `relocation`, `preference`;
- `magnitude`: `streams`, `types`, `ml_constant`, `ml_distance` (`a` and `b`; absent, no distance correction; determine `ml_constant`
  again after changing it, and note that an event without an origin is taken to lie under the summit), `pre_filter`, `water_level`, `order`, `md`, `wa`;
- `classification`: `mode`, `model`, `streams`, `mapping`, `thresholds`, `lag_s` and the measure settings;
- `rsam`: `enabled`, `input_channel` (HHZ, or a list as above: the first code each station has), `lag_s` (120); `spectral`: the same plus `ssam`, `fi` and `dsar` bands;
- `alerts.rules`; `waveforms.mains_hz` for the notch filter.

## Permissions

The `events.*` section of `contracts/authz/permissions.yaml` (see [../architecture/auth.md](../architecture/auth.md)).
Most are on a catalogue or an event: viewers read; analysts create events and assessments; editors change events
they may edit; reviewers review, propose, import, queue relocation runs and change volcano settings
(`events.settings.update` is on the platform). The applications hold their own relations: `measurer`
(`events.events.measure`), `locator` (`events.events.locate`, `events.relocations.work`) and `classifier`
(`events.events.classify`); the detectors are analysts in `main`. Each service's `service.yaml` lists what it
calls. The locator's trial API asks IAM (`LOCATOR_IAM_URL`) whether the caller holds `events.events.update` on the
event. The Picker app declares its permissions in `console/apps/picker/src/index.tsx`.

## Running and testing

- **Locally:** `make demo` (`scripts/local/demo.sh up`) runs the stack and, with `SCI_PYTHON` pointing at a Python with
  ObsPy, NumPy, SciPy and scikit-learn, the applications. The locator needs `make location-tools`; the ML picker
  starts only with `MLPICKER=1` and SeisBench installed. See [../getting-started/running.md](../getting-started/running.md).
- **Unit tests:** `cd services/<name> && python -m pytest -q tests` on synthetic data; `make python-check` adds ruff
  and mypy. The locator's tests also run NonLinLoc and GrowClust when the tools are built; `MLPICKER_REAL_MODEL=1`
  runs the real PhaseNet. Events: `go test ./internal/events/` in `platform`, which needs `TEST_POSTGRES_URL`.
- **End to end** (see [../getting-started/testing.md](../getting-started/testing.md)): `make e2e-waveform` (gateways
  to archive with injected failures), `scripts/e2e/picker-locate.sh` (trial location, saving it, a relocation run),
  `scripts/e2e/picker-tools.sh` (first motions, analyst magnitudes, QuakeML), `scripts/e2e/exchange.sh` and
  `scripts/e2e/alert-routing.sh`.
- **In the cluster:** `deploy/k8s/base/` has a folder per service (`events`, `ingest`, `seedlink`, `wavearchive`,
  `fdsnws`, `detector`, `mlpicker`, `locator`, `magnitude`, `classifier`, `rsam`, `spectral`).
