"""Model mode: a gradient-boosting classifier trained on reviewed events, learning the type codes directly."""

from __future__ import annotations

import json
import os
from collections import Counter
from datetime import datetime, timezone
from typing import Any

import joblib
import numpy as np
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.metrics import classification_report, confusion_matrix
from sklearn.model_selection import StratifiedKFold, cross_val_predict

from .features import FEATURES, vector

REVIEWED = ("reviewed", "final")
FORMAT = 1


def train(
    examples: list[tuple[dict[str, float], str]], min_examples: int = 30, folds: int = 5, seed: int = 0
) -> tuple[dict[str, Any], dict[str, Any]]:
    """A model and its cross-validated report from (measures, type) examples.

    Types with fewer than min_examples are left out (they stay with the rules); at least two types must remain.
    Measures no example has are left out of the model.
    """
    counts = Counter(t for _, t in examples)
    kept = sorted(t for t, n in counts.items() if n >= min_examples)
    excluded = {t: n for t, n in sorted(counts.items()) if n < min_examples}
    if len(kept) < 2:
        raise ValueError(f"need two types with at least {min_examples} reviewed events each; have {dict(counts)}")
    rows = [(f, t) for f, t in examples if t in kept]
    names = [n for n in FEATURES if any(n in f for f, _ in rows)]
    x = np.array([vector(f, names) for f, _ in rows])
    y = np.array([t for _, t in rows])
    clf = HistGradientBoostingClassifier(class_weight="balanced", random_state=seed)
    k = max(2, min(folds, min(counts[t] for t in kept)))
    pred = cross_val_predict(clf, x, y, cv=StratifiedKFold(n_splits=k, shuffle=True, random_state=seed))
    rep = classification_report(y, pred, labels=kept, output_dict=True, zero_division=0)
    version = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    report = {
        "version": version,
        "features": names,
        "types": kept,
        "excluded": excluded,
        "examples": len(rows),
        "folds": k,
        "accuracy": round(float(rep["accuracy"]), 4),
        "per_type": {
            t: {
                "precision": round(rep[t]["precision"], 4),
                "recall": round(rep[t]["recall"], 4),
                "support": int(rep[t]["support"]),
            }
            for t in kept
        },
        "confusion": {"labels": kept, "matrix": confusion_matrix(y, pred, labels=kept).tolist()},
    }
    clf.fit(x, y)
    return {"format": FORMAT, "classifier": clf, "features": names, "types": kept, "version": version}, report


def save(model: dict[str, Any], report: dict[str, Any], path: str) -> str:
    """Write the model (joblib) and its report (JSON beside it); returns the report's path."""
    joblib.dump(model, path)
    rpath = os.path.splitext(path)[0] + ".report.json"
    with open(rpath, "w") as f:
        json.dump(report, f, indent=2)
    return rpath


class Models:
    """Models loaded from disk, reloaded when the file changes."""

    def __init__(self) -> None:
        self.cache: dict[str, tuple[float, dict[str, Any]]] = {}

    def get(self, path: str) -> dict[str, Any]:
        """The model at path."""
        mtime = os.path.getmtime(path)
        hit = self.cache.get(path)
        if hit is None or hit[0] != mtime:
            m = joblib.load(path)
            if m.get("format") != FORMAT:
                raise ValueError(f"{path}: not a classifier model of format {FORMAT}")
            self.cache[path] = (mtime, m)
            return dict(m)
        return dict(hit[1])


def predict(model: dict[str, Any], features: dict[str, float]) -> tuple[str, float, dict[str, float]]:
    """The most probable type, its probability, and every type's probability."""
    p = model["classifier"].predict_proba(np.array([vector(features, model["features"])]))[0]
    probs = {str(t): round(float(v), 4) for t, v in zip(model["classifier"].classes_, p, strict=True)}
    best = max(probs, key=lambda t: probs[t])
    return best, probs[best], probs


def name(path: str, model: dict[str, Any]) -> str:
    """How a classification names its model: file name and training version."""
    return f"{os.path.basename(path)}@{model['version']}"


def agreement(pairs: list[tuple[str, str]]) -> dict[str, Any]:
    """Agreement of suggestions with analysts' types, from (suggested, final) pairs."""
    labels = sorted({t for p in pairs for t in p})
    idx = {t: i for i, t in enumerate(labels)}
    m = [[0] * len(labels) for _ in labels]
    for s, f in pairs:
        m[idx[f]][idx[s]] += 1
    per: dict[str, dict[str, float | None]] = {}
    for t, i in idx.items():
        tp = m[i][i]
        col = sum(row[i] for row in m)
        row = sum(m[i])
        per[t] = {
            "precision": round(tp / col, 4) if col else None,
            "recall": round(tp / row, 4) if row else None,
            "support": row,
        }
    agree = sum(m[i][i] for i in range(len(labels)))
    return {
        "events": len(pairs),
        "agreement": round(agree / len(pairs), 4) if pairs else None,
        "per_type": per,
        "confusion": {"labels": labels, "matrix": m, "rows": "final type", "columns": "suggested type"},
    }
