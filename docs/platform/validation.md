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
- **The service's ML** is log10(Amax in µm) plus a constant per volcano, with no distance term. It suits a network close
  to its vent. The analyst's Wood-Anderson ML in the Picker has the distance terms.

## Not compared

NonLinLoc and PRIDE PPP-AR are run as released. The moment tensor Green's functions are checked against analytical
solutions (`test_greens.py`), not another code. Amplitude source location, gas, lahar and thermal methods have no ObsPy
counterpart; their tests use synthetic sources.
