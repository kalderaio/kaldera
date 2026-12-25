"""mlpicker: a machine-learning phase picker as a second automatic detector.

For each volcano whose settings (events service, GET /v1/volcanoes, re-read every 30 to 60 s) turn it on, runs
SeisBench's PhaseNet (pretrained weights MLPICKER_WEIGHTS) on the three components (channels, default HH?) of each of
the volcano's stations from SeedLink, in
60 s windows advancing every 20 s, keeping only picks in each window's middle 40 s where the model has context on both
sides. P picks need probability >= 0.5, S >= 0.4; a pick seen in two windows is kept once. P picks on at least the
volcano's min_stations stations within 10 s make an event; each station's first S within 30 s after its P is attached.
Every pick is stored in the catalogue (POST /v1/picks, method phasenet-<weights>-v1) once no later window can change
it, associated or not. When the volcano's picks.associator is on, the catalogue's associator (in the locator) makes
the events and the picker only stores picks; otherwise events are posted as AUTO, automatic, preliminary, method
phasenet-<weights>-v1, linking their stored picks by id, with each pick's uncertainty from its peak width. An
overlapping STA/LTA event is merged into (post_automatic): picks with an uncertainty replace the STA/LTA's, and S
picks are added.

Rules:
  - Picks are placed on the station's vertical channel (FDSN source identifier ending _Z).
  - A station missing a component, or with a gap, is skipped for that window. A station silent for two minutes does
    not delay the others' events.
  - CPU only, MLPICKER_THREADS threads (default 2). Weights are read from SEISBENCH_CACHE_ROOT, filled at image build
    time: nothing is downloaded at run time on site.
  - Replicas: every replica buffers SeedLink; only the leader (LEADER_LEASE, kaldera.lease) runs the model and
    posts, so a follower costs little CPU and takes over with full buffers (events being associated are lost).

Usage:
  app.py                         follow SeedLink and post events
  app.py --replay START END      run over an archived window through dataselect, print the events, post nothing

Environment:
  KALDERA_FDSN_URL, KALDERA_EVENTS_URL, KALDERA_TOKEN  SDK settings (service:mlpicker: viewer of the stations,
                      analyst in main)
  MLPICKER_SEEDLINK      default localhost:18000
  MLPICKER_WEIGHTS       default instance
  LEADER_LEASE, POD_NAME leader election among replicas (kaldera.lease); unset: this process picks and posts
  MLPICKER_HTTP          health address, default :8101; /readyz is 200 while windows were picked in the last two minutes
"""

from .associate import ASSOC_S, S_AFTER_S, SAME_PICK_S, Associator
from .buffers import EDGE_S, STEP_S, WINDOW_S, Buffers
from .events import MAX_UNCERTAINTY_S, PickStore, post, to_event, to_pick, vertical_sid
from .model import THRESHOLD, Model, Pick, load_model
from .picker import Picker
from .volcanoes import VolcanoPickers, plans

__all__ = [
    "ASSOC_S",
    "EDGE_S",
    "MAX_UNCERTAINTY_S",
    "SAME_PICK_S",
    "STEP_S",
    "S_AFTER_S",
    "THRESHOLD",
    "WINDOW_S",
    "Associator",
    "Buffers",
    "Model",
    "Pick",
    "PickStore",
    "Picker",
    "VolcanoPickers",
    "load_model",
    "plans",
    "post",
    "to_event",
    "to_pick",
    "vertical_sid",
]
