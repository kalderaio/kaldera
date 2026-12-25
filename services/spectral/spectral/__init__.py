"""spectral: 1-minute spectral amplitude for every vertical channel, published as derived streams.

Per minute, for each volcano whose settings (events service, GET /v1/volcanoes) turn spectral on, and each of the
volcano's stations with the input channel and registered output streams:
  - SSAM: mean absolute amplitude in log-spaced bands, in counts. Location SS, channels UX0 to UXF, one per band,
    lowest first. Read together, the bands are a long-term spectrogram.
  - Frequency Index: log10 of the mean absolute amplitude in an upper band over that in a lower band. FI.UXZ.
  - DSAR: median absolute displacement in one band over that in a higher band, displacement being velocity
    integrated in the frequency domain. DS.UXZ.
Streams carry integers, so the Frequency Index and DSAR are stored multiplied by 1000. Only the registered outputs of
a station are published. Reads through FDSN dataselect and station, writes through stream append.

Method: each minute is measured on its own window, the minute plus 10 s of neighbouring samples on each side, with
the mean removed and the outer 5 s tapered. One FFT per window; each band is the inverse FFT of the spectrum kept
inside the band, and the measure is taken over the minute's own samples, so filter edges fall in the padding. One
spectrum serves every band and the integration (divide by 2*pi*i*f, zero at 0 Hz), and the result does not depend on
how a computation is split into windows.

Rules:
  - A minute is published only when at least 95% of its samples are present. A gap stays a gap.
  - Values are a pure function of the input, so recomputing a window republishes identical records, which the
    platform stores once. Retries and restarts are safe.
  - Live mode waits the volcano's lag_s after a minute ends, so late blocks have time to arrive. Input channel, lag,
    stations and bands are the volcano's settings, re-read every 30 to 60 s, so a change applies without a restart.
  - A band above the channel's Nyquist frequency is not published; a ratio with such a band is not either.

Usage:
  app.py --once --start 2026-11-28T00:00:00 --end 2026-11-28T01:00:00 [--channel HHZ]   compute a window and exit
                                                                        (default bands)
  app.py                                                                run continuously

Environment:
  KALDERA_FDSN_URL, KALDERA_INGEST_URL, KALDERA_EVENTS_URL, KALDERA_TOKEN, KALDERA_PRODUCER  SDK settings
  SPECTRAL_STATE          default .state/spectral.json
  LEADER_LEASE, POD_NAME  leader election among replicas (kaldera.lease): only the leader computes and publishes
  SPECTRAL_HTTP           health address in live mode, default :8104; /readyz is 200 only when a computation
                          succeeded within the last 3 minutes plus the lag
"""

from .compute import (
    DSAR_LOC,
    FI_LOC,
    MIN_COVERAGE,
    MINUTE,
    RATIO_CHA,
    SCALE,
    SSAM_LOC,
    above_nyquist,
    compute,
    minute_values,
    outputs,
    sid,
    ssam_channel,
    targets,
)
from .measures import Config, Measures, config_from_settings, log_bands, measure

__all__ = [
    "DSAR_LOC",
    "FI_LOC",
    "MINUTE",
    "MIN_COVERAGE",
    "RATIO_CHA",
    "SCALE",
    "SSAM_LOC",
    "Config",
    "Measures",
    "above_nyquist",
    "compute",
    "config_from_settings",
    "log_bands",
    "measure",
    "minute_values",
    "outputs",
    "sid",
    "ssam_channel",
    "targets",
]
