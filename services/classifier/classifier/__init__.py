"""classifier: a suggested type for every event in the catalogue, never the type itself.

For each created event, and each whose time, duration or picks change: reads its window on the volcano's
classification streams (default its magnitude streams, else the event's picked vertical channels) from pre_s before
the event time to post_s after its end (duration_s, or default_duration_s; at most max_window_s), band-passes it
(highpass_hz to lowpass_hz) and measures per station:

    snr          peak of the envelope / median envelope of the pre_s before the event (Hilbert, smooth_s mean)
    duration_s   first to last time the envelope is above envelope_k times that noise
    rise_s       from that onset to the envelope's peak (impulsiveness)
    decay_s      from the peak until the envelope falls below peak/e
    kurtosis     of the signal from 2 s before the onset to 3 s after (Pearson; 3 for Gaussian noise, high for
                 an impulsive onset)
    peak_hz, centroid_hz   of the Welch amplitude spectrum between onset and end
    fi           Frequency Index, log10(mean amplitude fi_high_hz / mean amplitude fi_low_hz), default 10-20 / 1-2 Hz

and combines them by the median over stations, with the network measures has_s (an S phase is picked), sp_s (median
S-P over streams with both picks), n_stations, and infrasound_snr (snr on infrasound_streams, when set).

Rules mode (the default) gives a signal class by these tests, in order:

    snr < noise_max_snr (3)                                    noise
    infrasound_snr >= explosion_min_infrasound_snr (5)         explosion (only with infrasound_streams)
    peak_hz < vlp_max_peak_hz (0.5)                            vlp
    sp_s >= tectonic_min_sp_s (3)                              tectonic
    duration_s >= long_min_duration_s (120) and fi < hf_min_fi (-0.4)                tremor
      ... fi >= hf_min_fi, emergent, duration_s >= pyroclastic_min_duration_s (150)  pyroclastic_flow
    fi >= hf_min_fi, emergent, duration_s >= rockfall_min_duration_s (20)          rockfall
    fi >= vt_min_fi (-0.4)                                     vt
    fi <= lp_max_fi (-1.0)                                     lp
    otherwise                                                  hybrid

Emergent means rise_s > impulsive_max_rise_s (1.5). Margins are measured in scale units per measure (log10 for snr,
peak_hz, duration_s and infrasound_snr); the confidence is 0.5 + 0.5·tanh(m), m the margin of the closest test that
would change the class, and the class that test would give is the alternative, with 1 - confidence. The volcano's
mapping turns a class into its type code; a class without one is never suggested.

Model mode (mode "model", model a path): a HistGradientBoostingClassifier from `classifier train` predicts the type
code from the same measures (missing ones as NaN), with confidence its probability. Types with fewer than
min_examples (30) reviewed events are left out of training; when the rules suggest such a type, the rules' suggestion
is written instead.

Rules:
  - The suggestion is written with PUT /v1/events/{id}/classification for the event version it was made for; on a
    conflict the event is read again and classified once more. The event's type is never changed.
  - A change waits until the volcano's lag_s (default 60) after the end of the event's window, so its data are
    archived; the event is then read again and classified as it is.
  - Deleted and rejected events, and changes to an event's type, status, measurements or classification alone, are
    not classified.
  - At start, and after losing the change stream, events of the last CLASSIFIER_BACKFILL hours without a
    classification are classified.

Usage:
  app.py                                         follow the catalogue
  app.py --event <id>                            print the measures and suggestion, write nothing
  app.py --replay START END                      classify every event in the range again, and exit
  app.py train --volcano V --start S --end E     train on reviewed and final events, write the model and report
  app.py evaluate --volcano V --start S --end E  agreement of suggestions with analysts' types

HTTP (every replica): POST /v1/measure gives the measures, band energies (bands_hz) and envelopes of a selected
window, and the suggestion they would get, writing nothing; waveforms are read with the caller's token. Needs
classifier.measures.read.

Settings: the volcano's classification object in its settings (events service, GET /v1/volcanoes), re-read every 30
to 60 s: mode, model, streams, infrasound_streams, mapping, thresholds, scales, pre_s, post_s, default_duration_s,
max_window_s, highpass_hz, lowpass_hz, smooth_s, envelope_k, fi_low_hz, fi_high_hz, min_examples, lag_s, bands_hz.

Environment:
  KALDERA_FDSN_URL, KALDERA_EVENTS_URL, KALDERA_TOKEN  SDK settings (service:classifier: viewer of the stations,
                      classifier)
  CLASSIFIER_BACKFILL  hours, default 24
  LEADER_LEASE, POD_NAME leader election among replicas (kaldera.lease): only the leader classifies
  CLASSIFIER_HTTP      HTTP address, default :8106; /readyz is 200 while the change stream is connected
  CLASSIFIER_IAM_URL   IAM, which decides callers' permissions (default http://localhost:8091)
"""

from .classify import classify, suggest
from .features import FEATURES, combine, station
from .follower import App, fingerprint
from .model import Models, agreement, predict, train
from .rules import Decision, decide
from .settings import CLASSES, Settings, settings

__all__ = [
    "CLASSES",
    "FEATURES",
    "App",
    "Decision",
    "Models",
    "Settings",
    "agreement",
    "classify",
    "combine",
    "decide",
    "fingerprint",
    "predict",
    "settings",
    "station",
    "suggest",
    "train",
]
