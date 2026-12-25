# Checking the science against ObsPy

The seismic calculations in the services and in the console are checked against ObsPy 1.5 and SciPy, on synthetic
data with a known answer wherever there is one. The checks run with the unit tests, so a change that moves a result
fails the build.

This says that the arithmetic agrees with the reference software. It does not calibrate anything: an ML constant, an
Md formula, a velocity model or an alarm threshold is still the observatory's to determine for its own volcano.

## What is compared

| Calculation | Where | Reference | Agreement required |
|---|---|---|---|
| Butterworth filters | `platform/internal/dsp` | SciPy `sosfilt` | 1e-9 of the peak |
| PPSD | `platform/internal/ppsd` | ObsPy `PPSD` | 1 dB (median) |
| Recursive STA/LTA | `services/detector` | ObsPy `recursive_sta_lta` | see `test_detector.py` |
| STA/LTA, notch, resampling in the console | `wavecharts/src/dsp` | the detector, SciPy | see `signal.test.ts` |
| Response removal (velocity, displacement, acceleration) | `wavecharts/src/dsp` | ObsPy `remove_response` | 0.5 % of the peak |
| Wood-Anderson trace | `wavecharts/src/dsp` | ObsPy displacement and `paz_to_freq_resp` | 0.5 % of the peak |
| Amax for ML | `services/magnitude` | ObsPy `remove_response`; known ground motion | 0.1 %; 3 % |
| RSAM | `services/rsam` | ObsPy `slide` and `detrend` | exact, in counts |
| SSAM, frequency index, DSAR | `services/spectral` | ObsPy band-pass, 8 corners, zero phase | 5 % (bands from 1 Hz); 0.03 for the index |
| First P time and takeoff angle | `wavecharts/src/dsp/takeoff.ts` | ObsPy TauP, layered model, 0.5 to 90 km | 0.5 %, 0.3° |
| Rotation to N-E and R-T | `wavecharts/src/dsp/rotate.ts` | ObsPy `rotate2zne`, `rotate_ne_rt` | 1e-9 |
| Particle motion | `wavecharts/src/dsp/polarization.ts` | ObsPy `flinn` | 0.2° |
| Welch spectrum | `wavecharts/src/dsp/spectrum.ts` | SciPy `welch` | 0.1 % |
| Nodal and auxiliary planes, P, T and N axes | `services/momenttensor`, `focal.ts` | ObsPy `mt2plane`, `aux_plane`, `mt2axes` | 0.05° to 0.1° |
| Array back-azimuth and apparent velocity | `services/infrasound` | ObsPy `array_processing` | 1°, 1.5 % |
| Distance and azimuth | locator, infrasound, console | ObsPy `gps2dist_azimuth` (WGS84) | 0.7 %, 0.5° |

The service tests are `tests/test_obspy.py` in each service. The console's reference values are made offline by
`response_ref.py`, `signal_ref.py` and `tools_ref.py` in `console/packages/wavecharts/src/testdata`; run them again only
when a method changes.

## Errors this found

- **Gaps read as ground motion.** The magnitude service filled gaps with zeros. On a digitizer with an offset that is a
  step, and half a second missing inside an event read as ML 1.9 instead of 0.9. A stream with a gap in the event is now
  left out of ML, and one with a gap between the noise window and the coda's end is left out of Md. Gaps elsewhere are
  joined by a straight line. The classifier's measures and the relocation's correlations join gaps the same way, and a
  moment tensor inversion leaves out a station with a gap in its window.
- **Gaps stacked as noise.** The daily correlation for dv/v keeps only the sign of each sample, which turned a gap into
  full-size noise. Gaps now stay empty, and a window with less than 90 % of its samples is not stacked.
- **Wood-Anderson damping.** The console paired the magnification 2080 with a damping of 0.8. Uhrhammer and Collins (1990)
  measured and recommend 2080 with 0.7; 0.8 belongs with the older 2800. ML was up to 0.06 too low near 1 Hz, and less
  than 0.01 above 5 Hz. ObsPy's own `estimate_wood_anderson_amplitude` still uses 0.8, so it differs by this much.

Results stored before these fixes keep their old values. Measure events again with the magnitude service's
`--replay START END`, and recompute dv/v from the velocity-change page, for periods with gaps.

## Known differences

- **Flat and round Earth.** Distances use a sphere or a local plane, not the WGS84 ellipsoid. They differ by up to 0.7 %
  within 30 km, which is far below the uncertainty of a volcano's velocity model.
- **Spectral bands** have sharp edges in the frequency domain, so a band's amplitude differs by a few per cent from a
  Butterworth filter's, more with a gentler filter.
- **Rectilinearity** is Jurkevics' (1988) 1 - (λ2 + λ3) / 2λ1. ObsPy's `flinn` uses 1 - √(λ2 / λ1), so the numbers are not
  interchangeable.
- **The service's ML** is log10(Amax in µm) plus a constant per volcano. By default it has no distance term, which suits a
  network close to its vent; `ml_distance` adds one. The analyst's Wood-Anderson ML in the Picker always has distance terms.

## Replay of a real eruption

`scripts/replay` runs the detector, locator, magnitude and RSAM code on 25 hours of the 2009 eruption of Redoubt Volcano,
Alaska, and compares the results with the Alaska Volcano Observatory's published catalogue (USGS Data Series 531). The
window has 1130 published events on 10 stations, a shallow swarm and the first explosion. The scripts and the sources are
described in `scripts/replay/README.md`. This does not run with the unit tests; run it after a change to these services.

Default settings, except the velocity model, which is the published catalogue's own, and the detector's `split_ratio` of 5
(off by default):

| What | Result |
|---|---|
| Location, analysts' picks, layered model | 1129 of 1130 located; median epicentre difference 0.4 km; median depth difference -0.2 km, spread 1.4 km |
| Location, analysts' picks, default half-space | median epicentre difference 0.7 km; depths 2.1 km shallower |
| Location, the detector's own picks | 929 events; median epicentre difference 2.6 km |
| Detection | 982 of 1130 events have a detection of their own (about 202 would by chance), 81 fall inside a longer one, 67 have none; 2200 detections in all |
| Trigger time against the analysts' P, where within 1 s | median 0.03 to 0.07 s late on eight stations, 0.37 s on RSO |
| ML | all 1129 events; median difference 0.12, spread 0.24, slope 0.73, correlation 0.70 |
| ML with `ml_distance` (a 1.11, b 0.00189) | all 1129 events; median difference 0.87, spread 0.17, slope 0.76, correlation 0.81 |
| Md, uncalibrated default formula | median difference 0.77, spread 0.75, correlation 0.23 |
| RSAM at the first explosion (06:38 UTC) | over three times the level before it in the same minute on 6 of 10 stations, a minute later on a seventh |

RED and RDJH rose by less than three times at 06:38 and passed it 24 minutes later, at a stronger signal at 07:02. RSO was
already clipped by the swarm and never did.

The median differences of ML are at the default constant of 1.4. They only say what constant this network needs: about 1.3
without the distance term and 0.5 with it.

### Problems it found, now fixed

- **Drifting sampling rates stopped a magnitude.** Older digitizers report rates such as 99.9995 Hz that change slightly
  between records. ObsPy refuses to merge such records, so 16 events got no magnitude. The classifier, relocation, moment
  tensor, dv/v and ML picker code merged the same way; similarity, infrasound and spectral left the odd records out; and the
  detector started the channel afresh. All now treat rates within 0.05 % as one (`kaldera.steady`, `kaldera.same_rate`).
- **A dense swarm was counted as fewer, longer events.** The detector joins events less than 15 s apart, which suits
  rockfalls. This is now the setting `merge_s`.
- **Events hidden behind the one before.** A triggered channel ignored everything until the signal died away, so a tiny
  event hid a larger one ten seconds later. With `split_ratio` set, a sudden burst starts an event of its own. Before, 590
  events had a detection of their own at a `merge_s` of 2 s; the detector's picks located 540, now 929 at the same accuracy.
- **Swarm events joined again in the catalogue.** Posting merged a detection into any overlapping automatic event, the
  detector's own last one included. An event that begins with a burst is now merged only into one with the same onset.
- **One channel code per volcano.** This network mixes `EHZ` and `BHZ`. The detector, RSAM and spectral settings now take a
  list in order of preference, and use one channel per station.
- **Clipped amplitudes counted in ML.** A stream whose counts are cut off flat in the event is now left out of ML; Md keeps it.
- **RSAM did not show clipped minutes.** Quality control only knew a 24-bit digitizer's full scale, so a 12-bit channel cut
  off at 2048 counts looked sound. It now finds peaks cut off flat at any level, and the RSAM graph marks those minutes:
  here 448 of RSO's 1500, 26 of DFR's and 3 of NCT's.

### Still open

- Analogue telemetry that saturates softly (REF, RDN) has no flat tops and is not recognised as clipped,
  in ML or in RSAM.
- `split_ratio` cuts signals that swell quickly into pieces: synthetic rockfalls and tremor of 70 s came out as several
  events. A stricter test that left the rockfalls whole lost much of the gain, so it is a setting, off by default.
- More than half of the detections match no published event. Many are visibly small events the analysts did not publish, but
  the share that is false is not known. Shifting the stations in time against each other gives about 530 chance groups,
  which is an upper limit; the detector gave about 1560 before.
- ML's slope stays below 1 with the distance term. Our amplitudes are not the cause: at the four stations they agree with
  the analysts' own (slope 1.00 to 1.06), and the analysts' amplitudes in Hutton and Boore's formula give a slope of 0.66.
  The published ML also depends on the period of the wave and falls off faster with distance, at about 1.6 to 1.9 times
  log10(R). A narrower band and leaving out noisy or clipped streams did not change it.

### Telling when a swarm starts

The detector's [swarm notice](seismic.md#the-automatic-applications) counts sudden onsets shared by the stations. Here it counted 50 to
101 an hour in the swarm's 16 hours, 33 in the hour after, then 0 to 12. It is raised at 20 and cleared at 10. Synthetic
rockfalls gave 0.02 to 0.32 onsets each and tremor of 1 to 2 Hz 0.73. The threshold is set on this one swarm.

### Other ways to separate a swarm

Tried on the same data, as the share of published events found within 1.5 s beyond chance:

| Method | Found |
|---|---|
| The detector as it was, `merge_s` 2 s | 44 % |
| PhaseNet (`instance` weights), P probability 0.5, the ML picker's setting | 25 % |
| PhaseNet, P probability 0.2 | 49 % |
| Template matching, 24 larger events of the first 12 hours | 52 % |
| The detector with `split_ratio` 5 | 84 % |

PhaseNet ran on six stations with empty horizontal components, because the downloaded data are vertical only. The ML picker
service needs all three components, so this is a lower limit for it. Templates found 29 of the 360 events after the
first 12 hours that the detector missed, some by chance. These two were tried with scripts that are not part of the replay.

## Not compared

NonLinLoc and PRIDE PPP-AR are run as released. The moment tensor Green's functions are checked against analytical
solutions (`test_greens.py`), not another code. Amplitude source location, gas, lahar and thermal methods have no ObsPy
counterpart; their tests use synthetic sources.
