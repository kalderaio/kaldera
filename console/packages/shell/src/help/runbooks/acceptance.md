# Pilot acceptance

For the team running the shadow period. The platform runs beside Scream! and the existing tools for 14 days with no
operational users. It is accepted when every criterion below is met, and when analysts agree to use it alongside
their existing tools.

## Before day 1: survey

Run from a gateway host:

```sh
screamcap record  -addr <scream-host>:1567 -out /srv/survey/capture -duration 48h
screamcap inspect -in /srv/survey/capture -map-out scream-map.draft.json > inspect.json
screamcap map     -draft scream-map.draft.json -inventory inventory.json [-pins pins.json] -out scream-map.json
screamcap gcf     -in /srv/survey/capture -out /srv/survey/gcf      # only if Scream! does not write GCF files itself
```

`inspect` must exit 0. It fails on decode errors or bytes it had to skip to find a packet start. It also reports:
- protocol versions and the v31 packet length;
- where the v31 sequence number sits (`v31_sequence_candidates`);
- gaps, duplicates and latency per stream.

Record the Scream! version and settings, and the status-block wording, which goes into QC's GPS patterns. `map` lists
every stream it cannot settle; pin those with the station team. Replay the capture through a test stack with
`make e2e-capture`-style runs (`screamsim serve -capture`) before the gateways go in.

## The 14 days

| Criterion | Target | Measured by |
|---|---|---|
| Sample exactness | No sample or time differences against Scream's GCF files, decoded with ObsPy | `scripts/test/acceptance/gcf_exactness.py --gcf <Scream's GCF dir> --map scream-map.json`, daily over the previous day |
| Completeness | ≥ 99.95% of samples archived within 1 hour; 100% of what Scream! still held after a reconnect | `GET /api/qc/v1/qc/report?from=&to=`: `completeness_within_hour`, and gateway `blocks_lost` = 0 |
| Latency | p95 ≤ 5 s, p99 ≤ 15 s from a block's end | the same report: `latency_p95_s`, `latency_p99_s` (latency to Kafka) |
| Failure drills | Zero loss in each | `scripts/test/acceptance/drill.sh <drill>`, then the report and the GCF check over the drill window |
| Agreement with the oracle | The SeisComP Scream! plugin and kaldera give identical samples | `gcf_exactness.py` run against the oracle's miniSEED export instead of GCF (same comparison, `--mseed`) |

Keep each day's report JSON and GCF check output in the acceptance folder. A failing day is investigated and the cause
is fixed before the clock continues. The 14 days are consecutive passing days.

## Failure drills

Run each one once during the 14 days, during working hours, with the station team told beforehand. `drill.sh` prints
what it is about to do, waits for confirmation, records the start and end times, and prints the report command for that
window.

| Drill | What happens | Expected |
|---|---|---|
| `gateway-kill` | `kill -9` of gateway A | B carries on; A recovers its gap from Scream! on restart |
| `gateway-reboot` | reboot of gateway B's host | as above |
| `scream-restart` | Scream! restarted by its operator | both gateways reconnect and recover what Scream! still holds |
| `ingest-outage` | ingest scaled to 0 for 1 hour | gateways buffer to disk, then deliver everything |
| `kafka-broker` | one Kafka broker pod deleted | producers and consumers fail over; no lost acknowledged write |
| `node-loss` | one cluster node drained and powered off for 30 minutes | everything keeps running on two nodes |
| `seq-wrap` | wait for Scream's 16-bit sequence to wrap (or force it on the test stack) | no gap at the wrap |

After each drill: the report for the drill window shows completeness 100% (within the hour), and the GCF check over the
window passes.
