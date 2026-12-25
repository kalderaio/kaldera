"""rsam: 1-minute Real-time Seismic Amplitude Measurement for every vertical channel, published as derived streams.

Per minute, for each volcano whose settings (events service, GET /v1/volcanoes) turn RSAM on, and each of the
volcano's stations with the input channel and a registered RSAM stream (location RS, channel UXZ): the mean
absolute amplitude after removing that minute's mean, in counts. Reads through FDSN dataselect and station, writes
through stream append; never touches gateways, Kafka or the archive.

Rules:
  - A minute is published only when at least 95% of its samples are present. A gap stays a gap.
  - Values are a pure function of the input, so recomputing a window republishes identical records, which the
    platform stores once. Retries and restarts are safe.
  - Live mode waits the volcano's lag_s after a minute ends, so late blocks have time to arrive. Input channel, lag
    and stations are the volcano's settings, re-read every 30 to 60 s, so a change applies without a restart.

Usage:
  app.py --once --start 2026-11-28T00:00:00 --end 2026-11-28T01:00:00 [--channel HHZ]   compute a window and exit
  app.py                                                                run continuously

Environment:
  KALDERA_FDSN_URL, KALDERA_INGEST_URL, KALDERA_EVENTS_URL, KALDERA_TOKEN, KALDERA_PRODUCER  SDK settings
  RSAM_STATE          default .state/rsam.json
  LEADER_LEASE, POD_NAME leader election among replicas (kaldera.lease): only the leader computes and publishes
  RSAM_HTTP           health address in live mode, default :8105; /readyz is 200 only when a computation
                      succeeded within the last 3 minutes plus the lag
"""

from .compute import MIN_COVERAGE, MINUTE, RSAM_CHA, RSAM_LOC, compute, minute_values, rsam_sid, targets

__all__ = ["MINUTE", "MIN_COVERAGE", "RSAM_CHA", "RSAM_LOC", "compute", "minute_values", "rsam_sid", "targets"]
