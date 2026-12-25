"""detector: automatic event detection from the realtime waveforms, posted to the catalogue.

One detector per volcano whose settings (events service, GET /v1/volcanoes, re-read every 30 to 60 s) turn it on,
over the volcano's stations and channel. Per channel from SeedLink: offset removal, causal Butterworth band-pass
(band_hz, default 1-15 Hz, order 4) and recursive STA/LTA (sta_s 1 s, lta_s 30 s) as running filters; the LTA is
frozen while triggered, so an emergent event is compared with the noise before it. A channel triggers above
trigger_on (3.5) and ends below trigger_off (1.5). A network event needs min_stations of the volcano's stations
triggering within 10 s; it starts at the earliest trigger and ends when every one has
ended (at most 300 s). A trigger within 15 s of the previous event's end extends it, since an emergent signal such as
a rockfall re-triggers as it waxes and wanes.

In a swarm the next event often comes while the last one still rings. With split_ratio set (off by default; 5 suits a
swarm), a burst of 0.5 s that many times stronger than the 4 s before it starts an event of its own on a channel
already triggered, min_stations must trigger within 3 s, and an event that begins with a burst is never joined to the
one before it, in the detector or in the catalogue. It also cuts a rockfall or tremor that swells quickly into pieces,
so it is for volcanoes in a swarm of earthquakes. The detector suggests turning it on when a swarm seems to start,
and off when it seems over, through the alarms service (see swarm.py).

First triggers become P picks. Events are posted as AUTO, automatic, preliminary, method stalta-v1, merged into an
overlapping automatic event the ML picker already posted. Every trigger is stored as a pick of its own first (POST
/v1/picks, method stalta-v1), and an event links its picks by id; triggers no network event takes are stored too,
unassociated, for the associator.

Rules:
  - A gap restarts the channel's filter and STA/LTA (30 s before it triggers again). Out-of-order records are ignored.
  - A channel's trigger is ended at 300 s, so a long tremor does not hold the detector.
  - No state on disk: events in progress at a restart are not posted. A volcano whose settings change starts
    afresh; the SeedLink selection follows the volcanoes' stations.
  - Replicas: every replica follows SeedLink and detects; only the leader (LEADER_LEASE, kaldera.lease) posts.
    A follower's filters and LTA are warm, so a takeover loses at most the events its predecessor held unposted.

Usage:
  app.py                         follow SeedLink and post events
  app.py --replay START END      run over an archived window through dataselect with the current settings, print
                                 the events, post nothing

Environment:
  KALDERA_FDSN_URL, KALDERA_EVENTS_URL, KALDERA_TOKEN  SDK settings (service:detector: viewer of the stations,
                      analyst in main)
  KALDERA_ALARMS_URL     the alarms service, for the swarm notices (signaller on the platform); unset: none are sent
  DETECTOR_SEEDLINK      default localhost:18000
  LEADER_LEASE, POD_NAME leader election among replicas (kaldera.lease); unset: this process posts
  DETECTOR_HTTP          health address, default :8109; /readyz is 200 while records arrived within the last minute
"""

from .events import METHOD, post, post_all, post_picks, to_event, to_pick
from .network import COINCIDENCE_S, MAX_EVENT_S, Detector, Network, Trigger
from .stalta import BAND, LTA_S, MERGE_S, SPLIT_RATIO, STA_S, TRIGGER_OFF, TRIGGER_ON, Channel, Tuning
from .swarm import Notifier, SwarmWatch
from .volcanoes import VolcanoDetectors, plans

__all__ = [
    "BAND",
    "COINCIDENCE_S",
    "LTA_S",
    "MAX_EVENT_S",
    "MERGE_S",
    "METHOD",
    "SPLIT_RATIO",
    "STA_S",
    "TRIGGER_OFF",
    "TRIGGER_ON",
    "Channel",
    "Detector",
    "Network",
    "Notifier",
    "SwarmWatch",
    "Trigger",
    "Tuning",
    "VolcanoDetectors",
    "plans",
    "post",
    "post_all",
    "post_picks",
    "to_event",
    "to_pick",
]
