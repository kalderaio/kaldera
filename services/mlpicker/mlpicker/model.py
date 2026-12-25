"""The model: PhaseNet with pretrained weights, adapted to a function from a Stream to picks."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass

from obspy import Stream

THRESHOLD = {"P": 0.5, "S": 0.4}


@dataclass(frozen=True)
class Pick:
    """One phase pick of the model."""

    station: str  # NET_STA_LOC
    phase: str
    time: float  # Unix seconds
    prob: float
    width: float  # seconds the probability stays above the threshold


#: The model, as the app uses it: a Stream in, picks out. SeisBench's classify is adapted to this in load_model.
Model = Callable[[Stream], list[Pick]]


def load_model(weights: str, threads: int) -> Model:
    """PhaseNet with pretrained weights, adapted to the Model signature."""
    import seisbench.models as sbm  # heavy (PyTorch): imported only when the model is needed
    import torch

    torch.set_num_threads(threads)
    net = sbm.PhaseNet.from_pretrained(weights)
    net.eval()

    def classify(st: Stream) -> list[Pick]:
        out = net.classify(st, P_threshold=THRESHOLD["P"], S_threshold=THRESHOLD["S"])
        return [
            Pick(
                station=p.trace_id.replace(".", "_"),
                phase=p.phase,
                time=float(p.peak_time.timestamp),
                prob=float(p.peak_value),
                width=float(p.end_time - p.start_time) if p.end_time is not None and p.start_time is not None else 0.0,
            )
            for p in out.picks
        ]

    return classify
