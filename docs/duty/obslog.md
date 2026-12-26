# Observation log and periodic reports

The observation log holds the visual observations that shift observers write at observation posts. The periodic
reports (6-hourly, daily, weekly and the monthly evaluation) are drafted from the platform's data, completed by an
observer, signed by a second person and published through Broadcast. The console app is `console/apps/obslog`. The
service is `platform/cmd/obslog` with its code in `platform/internal/obslog`, and its contract is
`contracts/openapi/obslog.yaml`.

## What it holds

| Thing | What it is |
|---|---|
| Post | An observation post of a volcano: its place, the bearing from the post to the summit (used to draw what the post sees), its distance, an optional camera stream and whether it is active. |
| Shift | One post's watch of a few hours (`settings.shift_hours`: 4, 6, 8, 12 or 24, from `shift_start_hour`, in the volcano's time zone). Opened by its first entry; open or signed. |
| Entry | One observation: time, weather, visibility, summit visibility, the plume (colour, intensity, height above the summit, drift), runs of avalanches, rockfalls or pyroclastic flows (direction, run-out, count, place), incandescence, sounds, notes and up to 6 camera frames. |
| Report | A periodic report for a volcano, kind and period: its data, the narrative and recommendations, the version and the report it corrects. It moves draft → submitted → signed. |
| Report template | How one volcano's reports of the chosen kinds are laid out: language, letterhead, footer and an ordered list of blocks. Optional. |
| Publication | A signed report's hand-over to Broadcast, with its state and delivery totals. |
| Settings | The shift length and start, the Broadcast groups reports are published to, and the Broadcast priority. |
| History | Every step of every report, newest last, never changed. |
| Board | A composition or template of the [Correlate](../analysis/correlate.md) app, kept here. |

## The log

An entry goes into the shift of its post that holds its time; an inactive post takes no entries, and a post with
entries is kept (set it inactive instead of deleting it). Entries can be edited or deleted while their shift is open.
Signing a shift needs at least one entry and freezes the shift and every entry in it, in the database: triggers refuse
any UPDATE or DELETE of a signed shift or of its entries (SQLSTATE 55000), and new entries for its hours are refused.

## Reports and their data

The period is in the volcano's time zone, as the events service names it: a 6-hourly report starts at 00, 06, 12 or
18 local; a daily report is a local date; a weekly report the seven days from a date; a monthly evaluation a calendar
month. One first version exists per volcano, kind and period.

A draft's data is read when it is created and again on refresh, from the services that own it, as `service:obslog`.
Nothing is copied into those services, and the data is frozen with the report when it is signed:
- events: event counts per type and the seismicity summary, the alert level at the start and end of the period, its
  changes, and the assessments published in it;
- the waveform archive: RSAM (the `RS` streams of the stations that monitor the volcano), level and peak per bin;
- deformation: line-length changes and radial tilt over the period, or over the 30 days before its end when the period
  is shorter than 7 days;
- lahar: rain per river, flow detections and lahars;
- aviation: the notices sent in the period;
- the period's observation log: plume heights, activity per direction, longest run-out, incandescence and the entries.

Each section has a status: `ok`, `unavailable` (its service failed), `forbidden` (the principal may not read it) or
`not_configured`. Six-hourly and daily reports are binned by hour, weekly and monthly by day.

The alert level and the activity assessments stay the events service's (the Activity assessment app). A report quotes the level
and links the assessments of its period; it never sets the level. The assessment editor shows the period's visual
observations, read from this service.

## Report templates

Without a template, a report has a narrative and recommendations. A reviewer can give a volcano its own template in
**Observation log → Settings → Report template**, starting from the example or from an imported JSON file. The template
belongs to the volcano and names the kinds of report it is used for, so weekly reports can have one while daily reports
do not. Nothing about any observatory's layout is built in.

A template is written on the page itself, with the last period's data in it: letterhead, headings, text, tables, charts,
photos, a signature and page breaks. Each text says how it starts in a new report. Select paragraphs and choose under
**In each report**; only those paragraphs change:

| In each report | What happens |
|---|---|
| Standard text | The template's words, with the period's numbers put in. |
| Repeated, but must be confirmed | The words of the last signed report of the same kind. Someone must confirm they still hold; the confirmation is dropped when the words or their numbers change. |
| Written each time | Starts empty. The words in the template are the instruction for the writer and do not print. |

Type `{` in text, a heading or a caption to choose a value by name. It is kept as a code in braces: `{period}`,
`{quakes.total}`, `{quakes.compare}`, `{plume.max}`, `{rockfall.list}`, `{rain.max}`, `{lahar.count}`,
`{line.<id>.change}` and others. A value nobody measured has no number: the code stays marked in the text, and the
report cannot be submitted until someone writes that part by hand or leaves the block out. Tables show earthquakes, flows
and rockfalls, rain, or measured distances. Charts show earthquakes and distances for up to 180 days, or rain and plume
height for the period. Photos are JPEG or PNG, at most 2 MB; the console shrinks larger ones.

### The editor

Templates and draft reports use the same editor. It shows A4 pages, and the pages end where the PDF's do: a paragraph,
list item, table, chart or photo is never cut in two, and a heading stays with what follows it. On a phone the document
is one long page.

| To | Do |
|---|---|
| Format | Use the toolbar, or Ctrl/⌘ with B, I, U, Z. Type `# `, `## ` or `### ` for a title, heading or subheading, and `- ` or `1. ` for a list. |
| Insert a table, chart, photo, heading, signature or page break | Type `/`, or use **Insert**. A photo can also be pasted or dropped on a report. |
| Insert a value | Type `{` or `@`, or use **Value**. |
| Move a block | Drag the handle beside it, or press Alt+Shift+↑ or ↓. |
| Change what a table or chart shows | Click it; its settings are in the pane at the right. |

A draft report saves itself two seconds after the typing stops. The audit trail gets one entry for each person in ten
minutes of writing, not one for each save. If someone else changed the report meanwhile, the save is refused, the page
stops taking changes and offers the latest version; nobody's words are overwritten. A template is saved only with
**Save template**, because it affects every later report.

A report can have blocks its template does not have. A template's block that is deleted from a report is listed under
**Left out of this report** and can be put back. **Before you submit** lists what is missing or must be confirmed.
The **Data** view shows everything the platform recorded for the period.

A drafted report keeps the layout it was made with when the template changes. **PDF** opens the browser's print window;
choose "Save as PDF". Chrome and Edge add the footer and page numbers. A report that is not signed says so on every page.

The assistant can draft the paragraphs that are written each time. It cannot change standard or repeated text, confirm
anything or add photos, and nothing is saved until a person edits or submits the report, or presses Ctrl/⌘+S.

An export leaves the logo out, because it is kept apart from the template.

## The two-person rule and immutability

An analyst drafts the report, writes the narrative and recommendations and submits it. A reviewer who neither wrote nor
submitted it signs it, once the period has ended, or returns it with a comment. A signed report is frozen in the
database: a trigger refuses any UPDATE or DELETE, and a CHECK keeps the signer different from the author.

A correction is a new draft version that names the report it corrects, copies its text, re-reads the data and says
what changes. A report has at most one correction, so corrections form a chain. Who corrected a report, its publication
and its history are kept beside the row, never written into it.

## Publishing

A reviewer publishes a signed report once. The service, as `service:obslog`, creates one email broadcast to the groups
in `settings.broadcast_groups` at `settings.broadcast_priority`, in Indonesian and English with the narrative as
written, then submits and sends it. When Broadcast's policy wants an approval, the publisher's token gives it, so
Broadcast's own rule and audit hold. A failed or unapproved publication can be retried. Delivery totals are read back
from Broadcast. The priority is routine or advisory: a warning needs a CAP alert, which a periodic report is not, and
Broadcast holds a routine message through its quiet hours (the report page then says so). The console also has a
print view of each report. A report with a template goes out as its plain text, without tables, charts and pictures.

## Who may do what

Permissions are on the platform (the `obslog.*` section of `contracts/authz/permissions.yaml`):
- viewers read the log and the reports;
- contributors write entries and sign their shift;
- analysts draft, edit, refresh, submit and correct reports;
- reviewers sign and return reports, publish them, and keep the posts, the settings and the report templates.

## Configuration

| Variable | Meaning |
|---|---|
| `OBSLOG_ADDR` | Listen address, default `:8118`. |
| `OBSLOG_DATABASE_URL` | PostgreSQL; required in production. Without it everything is kept in memory. |
| `OBSLOG_MIGRATE` | `auto` (default) applies migrations; `check` refuses to start while any are pending. |
| `OBSLOG_EVENTS_URL`, `OBSLOG_FDSNWS_URL`, `OBSLOG_REGISTRY_URL`, `OBSLOG_DEFORMATION_URL`, `OBSLOG_LAHAR_URL`, `OBSLOG_AVIATION_URL` | The services a report's data is read from. A source left out is reported as `not_configured`. |
| `OBSLOG_BROADCAST_URL` | Broadcast; required in production. |
| `OBSLOG_TOKEN`, `OBSLOG_TOKEN_FILE` | The service's own token (`service:obslog`); the file is read on every use. |

The usual `TOKENS_FILE`, `SIGNING_PUBLIC_KEYS_FILE`, `AUTH_REVOCATIONS_URL` and `AUTHZ_*` variables apply.

## Running it

- **Locally:** `scripts/local/demo.sh up` creates the database, issues the service token, runs `obslog seed` (sample posts
  around the registry's first volcano, three days of sample observations and two daily reports, all marked as sample;
  only when no post exists) and starts the service on :8118.
- **Tests:** `go test ./internal/obslog/` runs on an in-memory store that keeps the same rules. Set
  `TEST_POSTGRES_URL` to run on Postgres, and `TEST_OPENFGA_URL` to check against a real OpenFGA.
- **End to end:** `make e2e-obslog` runs against the demo, with real sign-ins.
- **In the cluster:** `deploy/k8s/base/obslog`. A migration Job runs first, then two replicas run with
  `OBSLOG_MIGRATE=check`. The secrets are `obslog-database` and `obslog-service-token`, an IAM service token for
  `service:obslog` stored in OpenBao at `platform/obslog-service-token`. Grant it viewer on the platform and on the
  main catalogue, so it can read a report's data, and operator on the platform, so it can create and send broadcasts.
