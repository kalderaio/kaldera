# Alarms & on-call

Alarms & on-call gathers the conditions the platform's services raise into one alarm list. It routes each alarm to
the team on duty, pages the person on duty through Broadcast, and escalates until someone acknowledges. It also keeps
the on-call rota. The console app is `console/apps/alarms`. The service is `platform/cmd/alarms` with its code in
`platform/internal/alarms`, and its contract is `contracts/openapi/alarms.yaml`.

Sources keep their own thresholds. This service never decides that something is wrong: it takes what each owning
service reports and adds routing, paging, escalation and a record.

## Sources

| Source | How it feeds in | Raised when | Priority |
|---|---|---|---|
| Event triggers (picker and detector activity alerts) | The events service's `alert.activity.v1` Kafka topic, consumed as group `alarms`; `GET /v1/alerts?state=firing` is polled as well, so a missed or old message is reconciled | an alert fires or updates; it clears when resolved | critical → critical, warning → high, info → low |
| Platform health, including Kafka consumer lag | `GET /v1/health` on the health service, polled; the open incidents, with their root cause | an incident is open; it clears when the incident closes | high for services, the data-services layer, gateways and acquisition servers; low for a single stream; medium otherwise |
| Lahar | `GET /v1/alarms` on the lahar service, polled | a river is at watch, warning or flow | watch → medium, warning → high, flow → critical |
| Aviation notices | `GET /v1/volcanoes` on the aviation service, polled | a volcano's notice is overdue for re-issue | high |
| Gas | `GET /v1/alarms` on the gas service, polled | a volcano's SO2 flux or a gas ratio is above the thresholds the gas service keeps | watch → medium, warning → high |
| Repeating events | `GET /v1/alarms` on the similarity service, polled | the rate of a family of repeating events jumped | medium |
| Amplitude source location | `GET /v1/alarms` on the ASL service, polled | a volcano's reduced displacement stayed above its threshold | high |
| Thermal | `GET /v1/alarms` on the thermal service, polled | a region of interest is over its threshold or anomalous, or there is a new satellite hotspot | watch → medium, warning → high |
| Infrasound | `GET /v1/alarms` on the infrasound service, polled | an explosion from the vent is above the reduced pressure levels | watch → medium, warning → high |
| Multi-parameter criteria | evaluated here, on data read from the services that own it | the conditions of a criterion hold together | as the criterion sets |
| Network twin | `GET /v1/predictions` on the twin service, polled | a prediction is open | critical → medium, otherwise low |
| By hand | `POST /v1/alarms` | someone raises one | as chosen |
| Service signal | `POST /v1/signals` with a service token | a service raises or clears a keyed condition; the detector suggests a [swarm setting](../seismology/seismic.md#the-automatic-applications) this way | as sent; low for the detector |

A poll that fails changes nothing: the alarms from that source stay as they were, and the failure shows under
Settings → Sources. Acknowledging here does not acknowledge in the source service.

## The alarm

An alarm has a priority (P1 critical to P4 low), a source, the place or part it is about, a dedup key, a timeline and
an escalation ladder. It moves through these states:
- **raised** when the source first reports the condition;
- **acknowledged** when someone takes it. This stops the ladder;
- **resolved** with a note. If the condition is still reported, the alarm stays resolved and inactive until the
  condition clears and comes back;
- **cleared** when the source stops reporting the condition before anyone resolves it.

The same condition, reported again, refreshes the open alarm. If it comes back within ten minutes of clearing, the
same alarm reopens, the flap is counted and nobody is paged again. A shelved alarm leaves the active board and does
not escalate until its time runs out. Shelving needs a reason and lasts 5 minutes to 7 days.

## Routing, the rota and escalation

Rules are tried in order. The first enabled rule that matches the source, the kind of place or part, the ids and the
lowest priority decides the team, and whether to page or only show the alarm on the board. An alarm that no rule
matches is shown as not routed.

Each team has members in rotation order, a duty head, a shift length and a start time. The person on duty is the
member whose turn it is, unless a cover puts someone else on duty for a while. A swap trades two shifts between two
people. The secondary is the next person in the rotation. A handover note can be written for each shift, during or
after it.

The team's ladder has up to six levels, each with a wait and a target (primary, secondary or duty head). Level 1 is
usually at once. Each level is paged when its wait has passed since the alarm was raised, as long as nobody has
acknowledged. Pages go through Broadcast's `POST /v1/pages`: a short message on the team's channels, sent at once to
the contacts whose email matches, with no approval and no quiet hours. The page says where to acknowledge.

## Drills

A drill sends a test alarm the way a real one goes, to find out whether an alarm would reach someone. Reviewers start
one on the Drills page (`alarms.drills.run`), or set a schedule there: every so many weeks, on a day and time in a time
zone. The person starting it chooses which source to imitate, the priority and how long people have to acknowledge.

The people on duty get a real message on the team's channels, with a title that starts with `[DRILL]`, and the ladder
climbs as usual. They acknowledge it like any alarm. The page shows each step as it happens, with the time since the
start:

| Step | Passes when |
|---|---|
| Source | the source was heard from within the last ten minutes; otherwise a warning, which does not fail the drill |
| Alarm rule | a rule sends such an alarm to a team and notifies it |
| On duty | the rota names someone |
| Message | Broadcast sent it; when the provider confirms delivery, the page says so |
| Acknowledged | someone acknowledged the test alarm within the limit (15 minutes unless changed) |

A failed drill raises a real alarm (source `drill`, priority high), because a real alarm would have failed the same
way. It clears when the same drill, with the same source and priority, next passes. Whoever started the drill or set
the schedule also gets a message in the inbox. Send alarms from the source `drill` to a team other than the one being
tested, so that a broken rota does not hide the warning about itself.

A drill does not start while another one runs or while a critical alarm is open. A scheduled one waits up to 12 hours,
then is left out, and the page says so. The last 200 drills are kept. They do not count on the board, in the analytics
or in what other services read.

**What a drill does not test.** It begins where a source's report arrives. Whether the picker, a gas instrument or a
camera would have noticed something is not tested; only when the source was last heard from is shown.

## The inbox

Each person has an inbox in the console at `/inbox`, opened from the bell or the search. It lists, newest first:
- every alarm of the last 90 days, open or ended, if the person may read alarms (`alarms.alarms.read`). Alarms are
  recorded whether or not anyone is signed in, so what happened overnight is there in the morning;
- the last 500 messages the console's apps showed that person, such as "Settings saved", also for 90 days.

Alarms are read from the alarm list, not copied, so an item shows how its condition ended. App messages are in
`alarms_inbox_messages`, and what each person has read is in `alarms_inbox_state`. An inbox is only ever its owner's:
the API takes the person from the token. Until someone first marks an item, items older than a day count as read.

The bell shows what needs attention now, from the owning services, and keeps its read state in the browser. Reading
or dismissing an item there marks it read in the inbox too, and marking it in the inbox updates the bell in the same
browser. "Mark all read" in the bell covers only what the bell shows. Station states (offline, backlog) appear in the
bell only; the inbox has them when health raises an alarm for them. If this service is down, the bell still works, and
app messages shown meanwhile are not kept.

## Analytics

Alarms per hour against the commonly used benchmark of six an hour, hours with more than ten (floods), alarms
raised three or more times (chattering), alarms open more than a day (standing), the mean time to acknowledge, and
the share acknowledged within ten minutes.

## Running it

| Variable | Meaning |
|---|---|
| `ALARMS_ADDR` | listen address, default `:8119` |
| `ALARMS_DATABASE_URL` | Postgres; empty keeps everything in memory |
| `ALARMS_TICK` | how often shelves expire, and the ladder and drills are checked, default 15 s |
| `ALARMS_POLL_EVERY` | how often the sources are polled, default 30 s |
| `ALARMS_FLAP_WINDOW` | how soon a returning condition counts as a flap, default 10 min |
| `ALARMS_HEALTH_URL`, `ALARMS_LAHAR_URL`, `ALARMS_AVIATION_URL`, `ALARMS_TWIN_URL`, `ALARMS_GAS_URL`, `ALARMS_SIMILARITY_URL`, `ALARMS_ASL_URL`, `ALARMS_THERMAL_URL`, `ALARMS_INFRASOUND_URL`, `ALARMS_EVENTS_URL` | source services; an empty one is not polled |
| `ALARMS_FDSNWS_URL`, `ALARMS_REGISTRY_URL`, `ALARMS_DEFORMATION_URL`, `ALARMS_FORECAST_URL` | more inputs of the multi-parameter criteria: amplitudes, stations, tilt and dv/v |
| `ALARMS_CRITERIA_SEED` | criteria written when the database holds none |
| `ALARMS_MIGRATE` | `auto` (default) or `check` |
| `KAFKA_BROKERS`, `ALARMS_KAFKA_GROUP` | the activity alert stream |
| `ALARMS_BROADCAST_URL` | Broadcast, for pages and whether a drill's message was delivered |
| `ALARMS_SERVICE_TOKEN_FILE` | the service's own token for the sources and Broadcast |
| `ALARMS_CONSOLE_URL` | the console's address, for the link in pages |

`alarms seed` reads the IAM users as JSON on standard input and adds two sample teams and five rules when there are no
teams yet. The demo does this, creates a Broadcast contact for each user, and runs the service with a 5 s tick and a
15 s poll. `make e2e-alarms` runs the end-to-end test against the demo.
