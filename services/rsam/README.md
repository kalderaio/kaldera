# rsam

1-minute RSAM for every vertical channel, published as a derived stream per station (`<NET>.<STA>.RS.UXZ`).
It reads with FDSN web services and writes with stream append, the pattern an observatory application follows.
See the docstring of the `rsam` package for the rules.

Run once over a window: `python app.py --once --start 2026-11-28T00:00:00 --end 2026-11-28T01:00:00`.
Needs ObsPy and NumPy. Tests: `python -m pytest -q tests`.

Code: the `rsam` package (modules by concern; its docstring carries the rules); `app.py` only starts it. Shared runtime (health server, the per-minute loop): `kaldera.runtime` in the SDK.
