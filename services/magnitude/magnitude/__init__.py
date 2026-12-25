"""magnitude: amplitudes, local and duration magnitude, and seismic energy for every event in the catalogue.

For each created or changed event: reads its window on the volcano's magnitude streams through FDSN dataselect,
corrects to ground displacement, measures Amax (half the peak-to-peak, in micrometres) per stream, and writes the
amplitudes, plus ML, Md and energy for the volcano's magnitude types, with PUT /v1/events/{id}/measurements:

    ML = mean over streams of (log10(Amax_um) + c)              c per volcano (Volcano 1 1.4)      method ML-amax-v1
         with ml_distance: + a·log10(R) + b·R per stream        a, b per volcano              method ML-amax-distance-v1
    Md = median over streams of (a + b·log10(τ) + c·Δ)          a, b, c per volcano (md)         method Md-coda-v1
    log10 E[erg] = 11.8 + 1.5 M,  E[J] = E[erg] * 1e-7          Gutenberg and Richter (1956)    method GR-1956

R is the hypocentral distance in km, from the event's origin to the station at its elevation. An event without an
origin is taken to lie under the summit (at sea level, or 1 km below a lower summit); without a summit in the
settings it gets no such ML. Turning ml_distance on or changing it changes what c must be, so determine c again.

τ is the coda duration in seconds: from the stream's first P pick (else the event's, else the event time) until the
1 s RMS envelope of the 1-20 Hz band-passed counts, after its peak within the event, falls below k (2) times the
RMS of the 20 s before the event (up to 2 s before it) and stays there for 5 s; a stream whose coda lasts beyond
max_s (300 s) is left out. Δ is the epicentral distance in km from the event's origin, 0 without one. The defaults
a = -0.87, b = 2.0, c = 0.0035 are the general formula of Lee, Bennett and Meagher (1972), uncalibrated for any
volcano until its md settings say so. Each magnitude is sent in magnitudes with its station count and uncertainty
(1.4826 times the median absolute deviation over streams); the preferred one, the first by the volcano's magnitude
order (default ML, then Md), is also the event's magnitude and gives its energy.

Instrument correction: with full response stages, ObsPy's remove_response to DISP with the volcano's pre-filter and
water level (disp-amax-v1); with only an overall sensitivity, a band-pass between the pre-filter's inner corners,
division by the sensitivity, and integration (disp-sens-v1). The method is recorded with each amplitude.

Rules:
  - Measurements are tied to the event's preferred origin (origin_id); those of earlier origins stay. When the
    preferred origin changes (a new location, an accepted relocation, a reviewer's choice) and the new one has no
    measurements yet, the event is measured again on it. The catalogue picks the preferred magnitude from the
    preferred origin's; an analyst's magnitude on an older origin is left for the analyst to measure again.
  - Measurements are written with the event version they were made for; if an analyst changed it meanwhile the
    platform refuses them (409) and the following change is measured instead. Writing them does not change the version.
  - Deleted and rejected events are not measured. A stream without data in the window is left out. So is one
    with a gap in the event (for ML and Amax) or between the noise window and the coda's end (for Md).
  - At start, and after losing the change stream, events of the last MAGNITUDE_BACKFILL hours without measurements
    are measured.

Usage:
  app.py                         follow the catalogue
  app.py --event <id>            measure one event, print the measurements, and exit
  app.py --replay START END      measure every event in the range again, and exit

Environment:
  KALDERA_FDSN_URL, KALDERA_EVENTS_URL, KALDERA_TOKEN  SDK settings (service:magnitude: viewer of the
                      stations, measurer)
  MAGNITUDE_BACKFILL  hours, default 24
  LEADER_LEASE, POD_NAME leader election among replicas (kaldera.lease): only the leader measures
  MAGNITUDE_HTTP      health address, default :8110; /readyz is 200 while the change stream is connected
"""

from .coda import MdSettings, coda_duration, md_settings
from .displacement import METHOD_RESPONSE, METHOD_SENSITIVITY, amax_um, displacement, has_stages
from .follower import App, unmeasured_origin, wanted
from .formulas import (
    METHOD_ENERGY,
    METHOD_MD,
    METHOD_ML,
    METHOD_ML_DISTANCE,
    distance_term,
    duration_magnitude,
    energy_joules,
    station_magnitude,
)
from .measure import clipped, has_gap, measure, onset, preferred, spread

__all__ = [
    "METHOD_ENERGY",
    "METHOD_MD",
    "METHOD_ML",
    "METHOD_ML_DISTANCE",
    "METHOD_RESPONSE",
    "METHOD_SENSITIVITY",
    "App",
    "MdSettings",
    "amax_um",
    "clipped",
    "coda_duration",
    "displacement",
    "distance_term",
    "duration_magnitude",
    "energy_joules",
    "has_gap",
    "has_stages",
    "md_settings",
    "measure",
    "onset",
    "preferred",
    "spread",
    "station_magnitude",
    "unmeasured_origin",
    "wanted",
]
