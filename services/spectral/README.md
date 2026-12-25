# spectral

1-minute spectral amplitude for every vertical channel, published as derived streams per station:
SSAM in 16 log-spaced bands (`<NET>.<STA>.SS.UX0` to `SS.UXF`, lowest band first, in counts), the Frequency Index
(`FI.UXZ`) and DSAR (`DS.UXZ`), both stored multiplied by 1000 (the streams' gain is 1000, so readers divide by it).
Read together, the SSAM bands are a long-term spectrogram. Built like `rsam`: FDSN web services in, stream append
out. See the docstring of the `spectral` package for the rules, the method and the settings.

Run once over a window: `python app.py --once --start 2026-11-28T00:00:00 --end 2026-11-28T01:00:00`.
Needs ObsPy, NumPy and SciPy.

Code: the `spectral` package (`measures` computes one window, `compute` reads and publishes, `live` and `cli` run
it); `app.py` only starts it. A station is processed only when its output streams are in the stream registry.
