"""One event's classification: measures, then a suggestion by the rules or the volcano's model."""

from __future__ import annotations

from typing import Any

from kaldera import Client, Event

from . import model as models
from .features import measure
from .rules import decide
from .settings import Settings


def suggest(features: dict[str, float], s: Settings, loaded: models.Models) -> dict[str, Any] | None:
    """The suggestion for an event with these measures; None when its class has no type mapped."""
    d = decide(features, s)
    rule_type = s.mapping.get(d.signal_class)
    if s.mode == "model":
        m = loaded.get(s.model)
        if rule_type is None or rule_type in m["types"]:
            best, p, probs = models.predict(m, features)
            return {
                "suggested_type": best,
                "confidence": p,
                "probabilities": probs,
                "signal_class": "",
                "method": "model",
                "model": models.name(s.model, m),
            }
    if rule_type is None:
        return None
    probs = {rule_type: d.confidence}
    alt = s.mapping.get(d.alternative or "")
    if alt and alt != rule_type and d.confidence < 0.99:
        probs[alt] = round(1 - d.confidence, 3)
    return {
        "suggested_type": rule_type,
        "confidence": d.confidence,
        "probabilities": probs,
        "signal_class": d.signal_class,
        "method": "rules",
        "model": "",
    }


def classify(client: Client, ev: Event, s: Settings, loaded: models.Models) -> dict[str, Any] | None:
    """The classification to write for the event as it is now; None without data or without a mapped class."""
    features = measure(client, ev, s)
    if not features:
        return None
    out = suggest(features, s, loaded)
    if out is None:
        return None
    return {"based_on_version": ev["version"], **out, "features": features}
