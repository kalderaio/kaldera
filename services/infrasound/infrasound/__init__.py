"""Infrasound arrays and dome tracking.

Infrasound: each volcano's arrays (a versioned settings document per volcano) are processed in sliding windows
behind real time. Pair delays from cross-correlation give the slowness of the arrival (PMCC-like), hence back-azimuth,
apparent velocity and correlation. Windows coherent at the speed of sound from the vent form detections: explosions
(short and strong) and degassing (sustained). Explosions go to the catalogue as automatic events and raise alarms;
where the array names a seismic channel, each detection carries its acoustic-seismic ratio.

Dome: each configured camera's new stills give rockfall (frame differencing) and incandescence (glow) detections in
user-drawn regions, and every few minutes a dome profile along a user-drawn baseline, as height and volume series.
Rockfall detections are linked to seismic events by time.
"""
