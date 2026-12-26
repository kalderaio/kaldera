# Settings in the database

Operational settings live in each service's own database as versioned JSON documents. People change them in the
console. Every replica picks a change up without a restart.

## The rule

Per-volcano tuning goes in a settings document. It does not go in environment variables or in code. A new volcano,
a different STA/LTA trigger or a moved summit is a document change, made by a person with the right permission and
recorded with who, when and why.

Environment variables are for deployment wiring: database URLs, the URLs of other services, tokens, listen
addresses, poll intervals and seed file paths. They are the same for every volcano a region watches.

Code holds defaults only. A field a document leaves out takes the default when the document is validated.

## The settings-document backend

`platform/internal/settingsdoc` is the shared Go package. Python services follow the same model in their own
`settings.py`.

- **Scope.** One document per scope. A scope is usually a volcano id. Other scopes are an observatory unit, a field
  gateway or an FDSN network.
- **Kind.** Each set of documents has a kind, such as `events.volcanoes` or `qc.tuning`. Exports carry it, and an
  import of the wrong kind is refused.
- **Storage.** One table per kind in the service's database, created by the service's migrations. Each row is one
  version of one scope: `scope`, `version`, `doc` (JSONB), `updated_by`, `updated_at`, `note`. A `NULL` doc means
  that version removed the scope. Rows are never updated or deleted.
- **Versions.** Every write adds a version. A write names the version it started from. If the scope has moved on,
  the write fails with a conflict (HTTP 409) and the caller reloads. Writes take an advisory lock per table, so
  replicas never interleave. A rollback writes an old version again as the next one.
- **Validation.** Each kind has a validator. It refuses unknown fields, so a typo is an error, not a silently
  ignored key. It fills defaults and returns the normalised document, which is what gets stored. Errors are HTTP
  400 with a message for the person who made the change.
- **Following changes.** Each replica polls a stamp (the table's highest row number) every `SETTINGS_INTERVAL`
  (default 5 s in the Go services). When the stamp moves, it reloads the current documents. If a reload fails, the
  replica keeps the documents it has.
- **Seeding.** On first start, when the table holds no scope at all, the service writes an export file as the
  first versions (for example `EVENTS_SEED`, `QC_SEED`, `HEALTH_SEED`, `THERMAL_SEED`; the defaults are in
  `deploy/local/config/`). After that the database wins and the file is ignored.
- **Audit.** Each change writes one structured log line marked `audit=true`, with the actor, scope and version, and goes to the
  platform's audit trail ([auth.md](auth.md#audit-trail)).
- **Development.** Without a database URL, QC and health keep the versions in a JSON file under `.state/`.

### HTTP shape

Services mount the same routes under a prefix, usually `/v1/settings`:

| Route | Does |
|---|---|
| `GET /v1/settings` | every scope's current document |
| `GET /v1/settings/{scope}` | one scope's current document |
| `GET /v1/settings/{scope}/history` | a scope's versions, newest first |
| `PUT /v1/settings/{scope}` | write the next version; a null doc removes the scope |
| `POST /v1/settings/{scope}/rollback` | write an earlier version again |
| `GET /v1/settings/export` | every current document as one JSON file |
| `POST /v1/settings/import` | write the scopes in a file that differ; `dry_run=true` only reports the diff |

An import writes all its changes in one transaction. It never removes a scope. Request and response bodies are in
each service's contract in `contracts/openapi/` and are rendered by the Developer app.

### Who may read and write

Each service checks two permissions from `contracts/authz/permissions.yaml`: `<service>.settings.read` and
`<service>.settings.update`. Reading needs the viewer relation on the platform. Writing needs reviewer for the
scientific settings (events, deformation, infrasound, thermal) and operator for the operational ones (QC, health).

## The volcano settings document

The events service holds one document per volcano (kind `events.volcanoes`, table `events_volcano_settings`,
scope: the volcano id). The code is `platform/internal/events/volcano_settings.go`, with `model.go` for the
`Volcano` type and `volcano_noise.go` for the noise block.

Top-level fields: `display_name`, `timezone`, `magnitude`, `location` (summit, velocity model, search volume),
`alerts` (rate rules), `classification` and `stations`, the volcano's seismic stations as `NET.STA`. Each automatic
application then has its own optional block:

| Block | Used by | Defaults filled when left out |
|---|---|---|
| `detector` | STA/LTA network detector | channel HHZ, 3 stations, 1–15 Hz, STA 1 s, LTA 30 s, on 3.5, off 1.5 |
| `mlpicker` | PhaseNet picker | channels `HH?`, 3 stations |
| `rsam` | RSAM | input channel HHZ, lag 120 s |
| `spectral` | SSAM, frequency index, DSAR | as RSAM, plus 16 bands 0.25–25 Hz, FI 1–2 / 10–20 Hz, DSAR 4.5–8 / 8–16 Hz |
| `similarity` | families and template matching | HHZ, 2–10 Hz, P window −0.5 to +4 s, CC 0.8, 2 stations, 30 days |
| `asl` | amplitude source location and reduced displacement | HHZ, 5–10 Hz, 60 s windows, surface waves, Q 50, 1.5 km/s, 4 stations, 12 km grid at 120 m around `location.summit` |
| `noise` | ambient-noise dv/v in the forecast service | HHZ, 0.5–2 Hz, coda 5–25 s, 5-day stacks, stretch 0.02, 30 days |
| `waveforms` | waveform tools | `mains_hz` for the notch filter, 0 for unset |

A block is off unless `enabled` is true. Validation also checks the block against the volcano: reference stations
must be among `stations`, and an enabled detector needs at least `min_stations` stations.

The applications read the result from `GET /v1/volcanoes` on the events service. They do not read the settings
routes. RSAM, for example, re-reads every 30 to 60 s. Changing what a similarity window is made of reprocesses the
events.

The same service keeps the alert routing as a second kind, `events.routing`, under `/v1/alert-routing/settings`.

## Hazard zones

A volcano's hazard zone map is a document of its own (kind `events.hazard-zones`, table `events_hazard_settings`,
scope: the volcano id), served at `/api/events/v1/hazard-zones` with the same history, restore, export and import, and
the same two permissions as the volcano settings. The code is `platform/internal/events/hazard_zones.go`. It is a
planning map: it shows where flows could reach, not where they are.

It holds a `title`, the `source` that issued it, the `issued` date and up to 12 `zones`, the most dangerous first, each
with a name, a meaning, a colour and its areas as WGS 84 polygons. Settings → Volcanoes → Hazard zones reads a GeoJSON
file, asks which attribute names the zones, and publishes on save. Export a shapefile as GeoJSON in WGS 84 first. A
file of more than 10,000 points is simplified, and the page says by how much at most (5 m to begin with); the service
refuses more than 50,000. The zones appear on the eruption page, on the maps of Lahar & rain and in Network & sites,
which also lists the places and links in each zone.

## Platform settings in IAM

IAM keeps one document for the whole installation in table `platform_settings`. It is a single row with a version
counter, not a settingsdoc table. It holds the observatory's name, the defaults for new users (language, time zone,
theme), support contacts and a notice shown under the top bar.

Every signed-in user can read it. The sign-in page reads a public subset (names and defaults). Only the platform
owner can change it (`iam.settings.update`). A change must name the current version. The audit trail records which
fields changed. Older versions are not kept.

The fields are `observatory` (`name` up to 80 characters, `short_name` up to 24), `defaults` (`language` `en` or
`id`, an IANA `time_zone`, `theme` `system`, `light` or `dark`), `support` (`name`, `email`, `phone`, `url`) and
`notice` (`text` up to 300 characters, `tone` `info` or `warning`); an empty value means the product default. The
routes are `GET /v1/settings/public` (no token; no contacts and no notice), `GET /v1/settings` and
`PUT /v1/settings` (409 with the current document when someone saved first; a save that changes nothing makes no
version). The shell shows the short name in the top bar ("kaldera" when none is set) and in the window title, the full name on the sign-in
page, the notice under the top bar on every page, and the support contact in the help drawer's About section. The
default language and theme apply to users who have not chosen their own.

## The event-type vocabulary

The events service keeps the event types. Administrators manage them in Settings → Event types: `POST`,
`PUT /v1/event-types/{code}`, `PUT /v1/event-types/order` and `DELETE /v1/event-types/{code}`, with
`GET /v1/event-types/usage` and `GET /v1/event-types/changes` (history in `event_type_changes`). A code is 1 to 16
capital letters, digits or `_`, starting with a letter, and never changes, because events, alert rules and the
QuakeML mapping refer to it. A type has English and Indonesian names, a `#rrggbb` colour, an observation kind, an
order and `active`; a deactivated type stays on its events but new events cannot use it. A type can be deleted only
when no event, deleted ones included, uses it. `AUTO`, which the detectors write, can be renamed and recoloured but
never deactivated or deleted.

## Each service's own documents

| Kind | Service | Scopes | Holds |
|---|---|---|---|
| `qc.tuning` | qc | `default` | flag thresholds, status-text patterns, SOH limits, noise PSD bands |
| `health.rules` | health | `platform` | staleness, owners by layer, Kafka lag limits, derived-product freshness (gateway canaries are in the registry) |
| `alarms.criteria` | alarms | volcano id | multi-parameter alarm rules, under `/v1/criteria` |
| `registry.inventory` | registry | FDSN network, `region:<id>` | the stream inventory |
| `deformation.network` | deformation | volcano id | reference station, GNSS stations, tiltmeters, EDM lines |
| `infrasound.arrays` | infrasound | volcano id | arrays, processing, detection, explosion alarm |
| volcano and camera kinds | thermal | volcano id, camera stream id | hotspot search and alarm, camera calibration and regions of interest |

Thermal stores both kinds in one `settings` table with a `kind` column and serves them at
`/v1/volcanoes/{id}/settings` and `/v1/cameras/{sid}/settings`. Its seed file has kind `thermal.settings`.

ASL and similarity have no documents of their own. They read their block of the volcano document.

## The Settings app

The console's Settings app (`console/apps/settings`) has five pages: Overview, General, Event types, Volcanoes and
Alert routing. General edits the IAM platform settings.

**Settings → Volcanoes** edits the events volcano documents, one topic at a time: a list beside the page groups them
under the volcano, earthquakes, continuous signals and alerts. `?section=` in the address opens a topic, such as `noise`
or `repeating`. It shows the stations on a map, the velocity model as a depth profile and the spectral bands on a
frequency axis. One save covers the changes in every topic. It saves through `/api/events/v1/settings` with the version
it loaded and keeps fields it does not edit. Each volcano shows its version, author and time, a history with rollback,
and an advanced JSON editor. Export and import of all volcanoes are at the top. Editing needs `events.settings.update`;
without it the page is read-only.

Other apps edit their own service's documents with the same shared panels from `@openkaldera/sdk`: Stream health
(QC tuning and health rules), Deformation and Infrasound.

See also [Platform model](platform-model.md), [Noise and QC](../seismology/noise-qc.md),
[Thermal](../measurements/thermal.md), [Infrasound](../measurements/infrasound.md) and [Alarms](../duty/alarms.md).
