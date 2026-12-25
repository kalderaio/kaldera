"""ROI temperatures and the rolling baseline they are judged against.

Each ROI gives its maximum, mean and 95th percentile per frame. A sample is anomalous when its ROI's chosen metric
stands anomaly_z robust deviations above the median of the previous baseline_h hours (the deviation is the scaled
median absolute deviation, at least 0.5 °C so a steady scene does not turn noise into anomalies), once the baseline
holds min_baseline samples.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timedelta

import numpy as np
from numpy.typing import NDArray

from .settings import FRAME_ROI, CameraTuning, Roi, VolcanoTuning
from .store import Sample, Store

MIN_SPREAD_C = 0.5


@dataclass(frozen=True)
class Stats:
    """One ROI's temperatures in one frame."""

    max_c: float
    mean_c: float
    p95_c: float


def mask(polygon: tuple[tuple[float, float], ...], height: int, width: int) -> NDArray[np.bool_]:
    """The pixels inside a polygon given in fractions of width and height."""
    from PIL import Image, ImageDraw

    img = Image.new("1", (width, height), 0)
    ImageDraw.Draw(img).polygon([(x * (width - 1), y * (height - 1)) for x, y in polygon], fill=1, outline=1)
    out: NDArray[np.bool_] = np.asarray(img, dtype=bool)
    return out


def roi_stats(temps: NDArray[np.float32], roi: Roi | None) -> Stats | None:
    """The ROI's statistics (the whole frame without one); None when it covers no valid pixel."""
    vals = temps if roi is None or roi.id == FRAME_ROI else temps[mask(roi.polygon, *temps.shape)]
    vals = vals[np.isfinite(vals)]
    if vals.size == 0:
        return None
    return Stats(float(np.max(vals)), float(np.mean(vals)), float(np.percentile(vals, 95)))


def baseline(values: list[float]) -> tuple[float, float]:
    """The median and robust spread of earlier values."""
    a = np.asarray(values, dtype=np.float64)
    med = float(np.median(a))
    mad = float(np.median(np.abs(a - med))) * 1.4826
    return med, max(mad, MIN_SPREAD_C)


def judge(
    store: Store,
    cam: CameraTuning,
    vt: VolcanoTuning,
    roi_id: str,
    metric: str,
    at: datetime,
    st: Stats,
    sha: str,
) -> Sample:
    """The sample with its baseline, deviation and verdict."""
    hours = cam.baseline_h or vt.baseline_h
    zlim = cam.anomaly_z or vt.anomaly_z
    prev = [s.metric(metric) for s in store.samples(cam.sid, roi_id, at - timedelta(hours=hours), at)]
    value = {"max": st.max_c, "p95": st.p95_c, "mean": st.mean_c}[metric]
    if len(prev) < vt.min_baseline:
        return Sample(cam.sid, roi_id, at, sha, st.max_c, st.mean_c, st.p95_c)
    med, spread = baseline(prev)
    z = (value - med) / spread
    return Sample(
        cam.sid, roi_id, at, sha, st.max_c, st.mean_c, st.p95_c, round(med, 3), round(spread, 3), round(z, 3), z >= zlim
    )


def frame_samples(
    store: Store, cam: CameraTuning, vt: VolcanoTuning, temps: NDArray[np.float32], at: datetime, sha: str
) -> list[Sample]:
    """The whole frame and every ROI of the camera, judged."""
    out = []
    for roi in (cam.roi(FRAME_ROI), *cam.rois):
        assert roi is not None
        st = roi_stats(temps, roi)
        if st is not None:
            out.append(judge(store, cam, vt, roi.id, roi.metric, at, st, sha))
    return out
