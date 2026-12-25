# classifier

A suggested type for every event in the catalogue. It follows the catalogue's change stream, reads each new or
re-picked event's window on the volcano's classification streams through FDSN dataselect, measures duration,
frequency content, Frequency Index, onset and decay, and writes a suggestion with its confidence and measures. The
analyst decides the type. Rules map the measures to a generic signal class and the volcano's mapping turns it into a
type code; a model trained on reviewed events can replace the rules per volcano. See the docstring of the
`classifier` package for the measures, thresholds and rules.

It works on the main catalogue, and on any other whose `settings.automatic` includes `classify`: it follows the
change stream of every catalogue it may read (`catalogue=*`) and keeps those.

- Classify one event and print the result, writing nothing: `python app.py --event <id>`.
- Classify a range again: `python app.py --replay 2026-11-28T00:00:00Z 2026-11-29T00:00:00Z`.
- Train: `python app.py train --volcano V --start S --end E --out V.joblib` writes the model, `V.report.json`
  (cross-validated per-type precision and recall, confusion matrix, features, version) and a measures cache.
  The volcano's classification settings then need `"mode": "model", "model": "<path>"`.
- Agreement of suggestions with analysts' final types: `python app.py evaluate --volcano V --start S --end E`.
- Measure a selected window, writing nothing: `POST /v1/measure` on its HTTP port (contracts/openapi/classifier.yaml),
  for the AI assistant's classification evidence. It needs `classifier.measures.read` (checked through IAM at
  `CLASSIFIER_IAM_URL`) and reads waveforms with the caller's own token, so the person's stream permissions apply.

Needs ObsPy, NumPy, SciPy, scikit-learn and joblib. Tests: `python -m pytest -q tests` (synthetic signals, no
platform needed).

Code: the `classifier` package (modules by concern; its docstring carries the rules); `app.py` only starts it.
Shared runtime (health server, catalogue following): `kaldera.runtime` in the SDK.
