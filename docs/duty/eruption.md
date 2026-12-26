# The eruption page

One screen for the people on duty while a volcano erupts: what is happening, what needs someone, the evidence, and
what has been seen, decided and sent. It is at `/eruption` in the console and is there in quiet times too, with the
same evidence, so nobody meets it for the first time in an eruption. The app is `console/apps/eruption`; the eruption
record is kept by the events service (`platform/internal/events/eruptions*.go`, contract
`contracts/openapi/events.yaml`).

## Declaring an eruption

A person on duty declares that an eruption has begun or ended. Nothing in the platform does it by itself, and
applications and service accounts are refused.

- **The question.** A critical activity alert that is firing, or that started in the last 12 hours, makes the page ask
  "Has an eruption begun?". Answer with "Declare an eruption" or "Not an eruption". The question does not come back for
  that alert.
- **Declaring** needs the time it began, in the volcano's time zone, and takes a note. It does not change the alert
  level and sends nothing: do those from the buttons at the top.
- **Ending and correcting.** The times can be corrected later, and an ended eruption can go on again. Periods of one
  volcano cannot overlap.
- **Taking back** is for one declared by mistake. It needs a reason. The record stays, marked as withdrawn.

Every step is kept with its time and the person's name. If two people change the record at once, the second is told
and nothing is overwritten.

## What the page shows

| Part | Where it comes from |
|---|---|
| Alert level, aviation colour, ash height | The published level, Aviation, and the newest plume height in Aviation or the observation log |
| Needs someone now | Alarms nobody has acknowledged, an aviation notice that is due, and a level with no published assessment since the eruption began |
| Crater camera | A camera at the volcano's places. One that is not streaming starts with a click, because watching uses the link to the place |
| Stations | The network, with the health of each station, over the published [hazard zones](../architecture/settings.md#hazard-zones) |
| Ground shaking | The live vertical waveforms of the two nearest stations that are sending. A station that stops gives its place to the next |
| Last 6 hours | RSAM of the nearest station sending, earthquakes per hour in the main catalogue, and plume heights, on one time axis with the eruption and the level changes marked |
| What happened | The observation log, alarms, aviation notices, broadcasts, level changes, the eruption record, and the lines added here |
| Can we trust the screen? | How many stations are sending, the age of the newest data, the cameras, and who is on duty |

Times are in the volcano's time zone. A broadcast does not name a volcano, so the list holds those for every volcano.
Each source is read with the person's own rights. One that does not answer, or that they may not read, is named on the
page. If the eruption record cannot be read, the page says so and never says "No eruption".

## On a full screen

On a computer the page fills the window: the columns end together, the charts take the height there is, and only the
list scrolls. The button at the top right shows it on the whole screen, larger and without the console's menus, for a
monitor in the duty room (`/eruption?wall=1`). That view shows a third station and only shows: it has no buttons to
declare, acknowledge or write, because anyone who walks past could press them. Give the monitor an
account of its own with the viewer role. Broadcasts need the operator role and exact station positions a separate
right, so without them the page names the broadcasts as missing and may leave stations off the map. "Leave wall display" goes back.

## Lines in the list

"What did you see or decide?" adds a line of up to 500 characters, marked as seen or decided, with the person's name.
A line cannot be changed or deleted: to correct it, add another. A full observation, with weather and visibility,
belongs in the [observation log](obslog.md) and appears in the same list.

## Who may do what

| Permission (main catalogue) | Role | Allows |
|---|---|---|
| `events.eruptions.read` | viewer | Reading the record, the lines and the question |
| `events.eruptions.declare` | analyst | Declaring, ending, correcting, taking back, and answering the question |
| `events.eruptions.note` | analyst | Adding a line |

## What it does not do

The hazard zones are a planning map: the page does not forecast where a flow will go. It has no positions of people in
the field. The record is not published to Kafka;
other programs read it from the API or the change stream (`eruption` and `eruption-note` on `GET /v1/events/stream`).
