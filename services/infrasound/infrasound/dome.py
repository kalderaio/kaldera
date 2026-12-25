"""Dome and rockfall tracking on a fixed camera's stills, kept deliberately simple.

Dome profile: along the user-drawn baseline (the dome's foot, in image fractions), each column is followed upward
until the sky starts. Sky and rock are told apart by one Otsu threshold over the band above the baseline; the sky is
the bright class by day on a visible camera and the dark class on a thermal one. The pixel scale comes from the
distance to the dome and the camera's horizontal field of view (square pixels). Heights are above the baseline; the
volume is that of the profile turned about its centroid (a solid of revolution), so its changes, not its value, are
what matter.

Rockfall: the change between two consecutive frames inside a region, after removing the region's overall
brightness change, counted where it exceeds a level and kept only in blobs (an opening removes speckle).
Incandescence: pixels above a level of glow inside a region; glow is the brightness on a thermal camera and red
over blue on a visible one (only incandescent rock is much redder than it is blue).
"""

from __future__ import annotations

import io
import math
from dataclasses import dataclass
from typing import Any

import numpy as np
from scipy import ndimage

Array = np.ndarray[Any, np.dtype[np.float64]]


@dataclass(frozen=True)
class Frame:
    """One still as brightness and glow, both 0 to 255."""

    gray: Array
    glow: Array

    @property
    def shape(self) -> tuple[int, int]:
        """(height, width)."""
        h, w = self.gray.shape
        return int(h), int(w)


def frame_of(rgb: np.ndarray[Any, Any], thermal: bool) -> Frame:
    """A frame from an RGB image (rows, columns, 3)."""
    a = np.asarray(rgb, dtype=np.float64)
    if a.ndim == 2:
        a = np.repeat(a[:, :, None], 3, axis=2)
    gray = 0.299 * a[:, :, 0] + 0.587 * a[:, :, 1] + 0.114 * a[:, :, 2]
    glow = gray if thermal else np.clip(a[:, :, 0] - a[:, :, 2], 0, 255)
    return Frame(gray, glow)


def decode(data: bytes, thermal: bool) -> Frame:
    """A frame from JPEG or PNG bytes."""
    from PIL import Image

    with Image.open(io.BytesIO(data)) as im:
        return frame_of(np.asarray(im.convert("RGB")), thermal)


def otsu(values: Array) -> float:
    """The threshold that best separates two classes of 0..255 values."""
    hist, edges = np.histogram(values, bins=256, range=(0, 256))
    p = hist.astype(np.float64) / max(1.0, float(hist.sum()))
    centres = (edges[:-1] + edges[1:]) / 2
    w0 = np.cumsum(p)
    m = np.cumsum(p * centres)
    mt = m[-1]
    with np.errstate(divide="ignore", invalid="ignore"):
        between = (mt * w0 - m) ** 2 / (w0 * (1 - w0))
    between[~np.isfinite(between)] = 0
    return float(centres[int(np.argmax(between))])


@dataclass(frozen=True)
class Baseline:
    """The dome's foot in image fractions, and how far above it the top is searched."""

    x0: float
    y0: float
    x1: float
    y1: float
    search: float = 0.4  # fraction of the image height


@dataclass(frozen=True)
class Profile:
    """Heights above the baseline at distances along it from its middle, in metres."""

    x_m: list[float]
    h_m: list[float]
    height_m: float
    area_m2: float
    volume_m3: float
    quality: float  # 0 to 1: how clearly sky and rock part, times the share of columns with a top found


def metres_per_pixel(width_px: int, distance_m: float, hfov_deg: float) -> float:
    """The ground size of one pixel at the dome's distance."""
    return 2 * distance_m * math.tan(math.radians(hfov_deg) / 2) / width_px


def profile(f: Frame, base: Baseline, m_per_px: float, sky_bright: bool, samples: int = 96, run: int = 3) -> Profile:
    """The dome's outline above the baseline."""
    h, w = f.shape
    img = ndimage.gaussian_filter(f.gray, 1.2)
    xa, ya, xb, yb = base.x0 * (w - 1), base.y0 * (h - 1), base.x1 * (w - 1), base.y1 * (h - 1)
    search = max(4, round(base.search * h))
    top = max(0, round(min(ya, yb)) - search)
    bottom = min(h - 1, round(max(ya, yb)))
    left, right = max(0, round(min(xa, xb))), min(w - 1, round(max(xa, xb)))
    band = img[top : bottom + 1, left : right + 1]
    thr = otsu(band.ravel())
    sky_mask = band > thr if sky_bright else band < thr
    sky_vals, rock_vals = band[sky_mask], band[~sky_mask]
    if sky_vals.size < 10 or rock_vals.size < 10:
        sep = 0.0
    else:
        sep = abs(float(sky_vals.mean()) - float(rock_vals.mean())) / (
            float(sky_vals.std()) + float(rock_vals.std()) + 1
        )
    length_px = math.hypot(xb - xa, yb - ya)
    xs, hs = [], []
    found = 0
    for i in range(samples):
        t = i / (samples - 1)
        px, py = xa + t * (xb - xa), ya + t * (yb - ya)
        col, row0 = round(px), round(py)
        column = img[max(0, row0 - search) : row0 + 1, col][::-1]
        is_sky = column > thr if sky_bright else column < thr
        height = len(column) - 1
        streak = 0
        for k, s in enumerate(is_sky):
            streak = streak + 1 if s else 0
            if streak >= run:
                height = k - run + 1
                found += 1
                break
        xs.append((t - 0.5) * length_px * m_per_px)
        hs.append(max(0, height) * m_per_px)
    x, hh = np.array(xs), np.array(hs)
    area = float(np.trapezoid(hh, x)) if len(x) > 1 else 0.0
    if area > 0:
        xc = float(np.trapezoid(hh * x, x)) / area
        vol = float(np.trapezoid(np.pi * np.abs(x - xc) * hh, x))
    else:
        vol = 0.0
    quality = min(1.0, sep / 3.0) * found / samples
    return Profile(
        [round(v, 2) for v in xs],
        [round(v, 2) for v in hs],
        round(float(hh.max()), 2),
        round(area, 1),
        round(vol, 0),
        round(quality, 3),
    )


@dataclass(frozen=True)
class Roi:
    """A region in image fractions."""

    id: str
    kind: str  # rockfall | incandescence
    x: float
    y: float
    w: float
    h: float

    def slices(self, shape: tuple[int, int]) -> tuple[slice, slice]:
        """Rows and columns of the region in an image of the shape."""
        hh, ww = shape
        r0, c0 = int(self.y * hh), int(self.x * ww)
        r1, c1 = max(r0 + 1, round((self.y + self.h) * hh)), max(c0 + 1, round((self.x + self.w) * ww))
        return slice(r0, min(r1, hh)), slice(c0, min(c1, ww))


def changed_fraction(prev: Frame, cur: Frame, roi: Roi, level: float) -> float:
    """The share of the region that changed by more than level between two frames, in blobs."""
    if prev.shape != cur.shape:
        return 0.0
    rs, cs = roi.slices(cur.shape)
    d = ndimage.gaussian_filter(cur.gray[rs, cs], 1.0) - ndimage.gaussian_filter(prev.gray[rs, cs], 1.0)
    d -= float(np.median(d))
    mask = ndimage.binary_opening(np.abs(d) > level, structure=np.ones((3, 3)))
    return float(mask.mean()) if mask.size else 0.0


def hot_pixels(cur: Frame, roi: Roi, level: float) -> int:
    """Pixels of the region glowing at or above level."""
    rs, cs = roi.slices(cur.shape)
    return int(np.count_nonzero(cur.glow[rs, cs] >= level))
