# Aviation

Aviation writes and sends the Volcano Observatory Notice for Aviation (VONA). A VONA tells area control centres,
meteorological watch offices and volcanic ash advisory centres a volcano's aviation colour code and its ash cloud.
The console app is `console/apps/aviation`. The service is `platform/cmd/aviation` with its code in
`platform/internal/aviation`, and its contract is `contracts/openapi/aviation.yaml`.

## What it holds

| Thing | What it is |
|---|---|
| Notice | The VONA fields of the ICAO PANS-MET template: volcano, position, area, source elevation, colour codes, activity, onset, duration, ash cloud height, height source, movement, remarks and the next notice. It moves draft → awaiting approval → sent. |
| Delivery | One per recipient of a sent notice: email through Broadcast, or AFTN. Each has a state (pending, sent, failed) and its events. |
| Observation | An ash or plume observation: when, source (visual, camera, pilot, satellite, radar), height above sea level or above the vent, colour, drift and a camera frame. |
| Recipient | Who receives notices: an email address or an AFTN address, with a role (ACC, MWO, VAAC, other). |
| Settings | The observatory's name and contact block, units, number carry-over, the re-issue policy, the two-person rule, the Broadcast priority and the AFTN gateway. |
| History | Every step of every notice, newest last, never changed. |

## The notice

The sent text is rendered by the service (the console previews it by the same rules) from the PANS-MET template: upper case, the
AFTN character set, heights rounded as ICAO asks (to 100 m, 1000 ft or 1 km). The date-time group and the number are
fixed when the notice is submitted, or sent directly. Numbers run per volcano and per year (`2026/7`), with an
optional start number, to continue the numbering of an earlier system within the year. Exercise and test notices (`STATUS: EXER` or `TEST`) are numbered
on their own and do not change the colour code.

A notice's colour code is the volcano's colour code once it is sent. The overview shows when the next notice is due:
- the ICAO minimum, by default: every 14 days at YELLOW, 7 days at ORANGE, 24 hours at RED;
- optionally more often while an eruption is in progress;
- sooner, when the last notice said `WILL BE ISSUED BY` a time.

## Sent notices cannot change

A sent notice is frozen in the database, not only in the API:
- a trigger refuses any UPDATE or DELETE of a notice row whose status is `sent` (SQLSTATE 55000), and a CHECK keeps a
  sent row's number and text;
- the history table refuses every UPDATE and DELETE;
- unique indexes allow one number per volcano and year, one notice awaiting approval per volcano, and one sent
  correction per notice.

A correction is a new notice that names the one it corrects, with its own number. Who corrected a notice, delivery
totals and history are read beside the row, never written into it.

## The two-person rule

With the rule on (the default), an analyst writes and submits a notice, and a reviewer who did not submit it approves
it, which sends it, or returns it with a comment. With the rule off, a reviewer sends a draft directly.

## Sending

Email goes through Broadcast. The service, as `service:aviation`, finds or creates the Broadcast contacts, creates a
broadcast whose body is the notice text exactly (with a CAP payload), and submits it. The person who approved the
notice then approves the broadcast with their own token, so Broadcast's own two-person rule holds: Broadcast sees
`service:aviation` submit and the person approve. If Broadcast refuses that approval, the email deliveries stay
pending (`broadcast_approval`) and can be retried. Delivery states are read back from Broadcast.

AFTN is a stub: with the gateway on, an AFTN delivery is marked sent (`gateway_stub`); with it off, failed
(`aftn_disabled`). An air-gapped site connects a real gateway (an AFTN or AMHS terminal of the air navigation service
provider) in its place.

## Who may do what

Permissions are on the platform (the `aviation.*` section of `contracts/authz/permissions.yaml`):
- viewers read notices, deliveries and observations;
- analysts write, submit and correct notices;
- analysts and operators record observations;
- reviewers approve, return and send, and retry deliveries;
- owners change the settings and recipients.

## Running it

- **Locally:** `scripts/local/demo.sh up` creates the database, issues the service token, runs `aviation seed` (sample
  notices for the registry's first volcano; idempotent), and starts the service on :8117.
- **Tests:** `go test ./internal/aviation/` runs on an in-memory store that keeps the same rules. Set
  `TEST_POSTGRES_URL` to run on Postgres, and `TEST_OPENFGA_URL` to check against a real OpenFGA.
- **End to end:** `make e2e-aviation` runs against the demo, with real sign-ins, and uses TEST notices.
- **In the cluster:** `deploy/k8s/base/aviation`. A migration Job runs first, then two replicas run with
  `AVIATION_MIGRATE=check`. The secrets are `aviation-database` and `aviation-service-token`, an IAM service token for
  `service:aviation` stored in OpenBao at `platform/aviation-service-token`. Grant it operator on the platform, so it
  can create and submit broadcasts.

Every change is serialised by one Postgres advisory lock, because numbering and the one-pending rule span notices.
