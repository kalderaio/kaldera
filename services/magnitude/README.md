# magnitude

Amplitudes, local and duration magnitude, and seismic energy for every event in the catalogue. It follows the
catalogue's change stream, reads each event's window on the volcano's magnitude streams through FDSN dataselect,
corrects to ground displacement with ObsPy, measures coda durations, and writes the measurements back. See the
docstring of the `magnitude` package for the formulas and rules.

It works on the main catalogue, and on any other whose `settings.automatic` includes `measure`: it follows the
change stream of every catalogue it may read (`catalogue=*`) and keeps those.

Measure one event and print the result: `python app.py --event <id>`; measure a range again:
`python app.py --replay START END`. Needs ObsPy, NumPy and SciPy.
Tests: `python -m pytest -q tests` (synthetic signals and metadata, no platform needed).

Code: the `magnitude` package (modules by concern; its docstring carries the rules); `app.py` only starts it. Shared runtime (health server, catalogue following): `kaldera.runtime` in the SDK.
