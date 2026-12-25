# Replay of a real eruption

Runs the platform's detector, locator, magnitude and RSAM calculations on recorded data and compares the results with
the catalogue the responsible observatory published. The other tests use synthetic data; this one has clipped
channels, dead telemetry, drifting digitizer clocks and overlapping events.

The data are 25 hours of the 2009 eruption of Redoubt Volcano, Alaska (22 March 12:00 to 23 March 13:00 UTC): a
shallow swarm and the first explosion after it. `dataset.py` holds the window, the stations and the velocity model.

## Run it

It needs Python 3.11 or later with ObsPy and SciPy, and about 200 MB in `.state/replay` (git ignores it). No service,
database or container is started.

```sh
scripts/tools/build-location-tools.sh       # once: NonLinLoc, into bin/location-tools
python scripts/replay/fetch.py              # waveforms, station metadata and the catalogue; a few minutes
python scripts/replay/compare.py            # two to four minutes; --only detect, locate, magnitude or rsam for one step
```

The report is `.state/replay/results/report.md`, with each step's numbers beside it as JSON. The results and what they
mean are in [validation.md](../../docs/seismology/validation.md#replay-of-a-real-eruption).

`python scripts/replay/catalogue.py` writes the published events, picks and magnitudes to
`.state/replay/catalogue.quakeml`. Import that file into a catalogue of kind external (Picker, Catalogues, Import) to
look at them on the map and in 3D. The waveforms are not loaded into the platform.

## Files

| File | What it does |
|---|---|
| `dataset.py` | The window, stations, velocity model and sources |
| `fetch.py` | Downloads; run it again to continue an interrupted download |
| `catalogue.py` | Reads the published CSS 3.0 tables; writes QuakeML |
| `compare.py` | The four comparisons and the report |
| `test_replay.py` | Tests of the scripts themselves, without the data |

## Sources to cite

- Waveforms and station metadata: Alaska Volcano Observatory network AV, <https://doi.org/10.7914/SN/AV>, from the
  EarthScope archive.
- Catalogue: Dixon, J.P., Stihler, S.D., Power, J.A., and Searcy, C., 2010, Catalog of earthquake hypocenters at Alaskan
  volcanoes: January 1 through December 31, 2009: U.S. Geological Survey Data Series 531, <https://pubs.usgs.gov/ds/531/>.

The catalogue report is in the public domain. No licence was found for the waveforms, so download them from the archive
and do not redistribute them with the platform.
