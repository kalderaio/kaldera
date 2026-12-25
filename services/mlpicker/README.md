# mlpicker

PhaseNet (SeisBench, pretrained weights) as a second automatic detector: P and S picks on each station's
three components from SeedLink, associated into events and merged with the STA/LTA detector's. See the `mlpicker`
package docstring for the rules; `app.py` only starts it.

Replay an archived window without posting: `python app.py --replay 2026-11-28T00:00:00 2026-11-28T01:00:00`.
Needs ObsPy, SeisBench and PyTorch. Tests: `python -m pytest -q tests` (a fake model; set `MLPICKER_REAL_MODEL=1` to
also run the real PhaseNet).
