# detector

Automatic event detection: STA/LTA per vertical channel and a network coincidence, from the platform's
SeedLink server. Each detection is posted to the catalogue as an automatic, preliminary `AUTO` event with a P pick per
station, for an analyst to classify or reject. See the docstring of the `detector` package for the rules.

Replay an archived window without posting: `python app.py --replay 2026-11-28T00:00:00 2026-11-28T01:00:00`.
Check it against the simulator's truth: `screamsim truth -start … -end …` lists the events of the volcanic signal.
Needs ObsPy, NumPy and SciPy. Tests: `python -m pytest -q tests`.

Code: the `detector` package (modules by concern; its docstring carries the rules); `app.py` only starts it. Shared runtime (health server, SeedLink, replay): `kaldera.runtime` in the SDK.
