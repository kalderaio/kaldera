"""Temperatures from a thermal camera's frame.

Radiometric frames carry a value per pixel: 16-bit PGM or TIFF counts turned into °C by the camera's scale and offset
(0.01 K per count by default), or a float TIFF already in °C. Palette frames (JPEG) carry colours: each pixel is
mapped back through the camera's palette onto the temperature span the frame's metadata gives (a JPEG comment such as
``kal-thermal palette=ironbow min=12.5 max=420``), or the span in the camera's settings, after a 3 × 3 median that
removes compression ringing.
"""

from __future__ import annotations

import io
import re
from dataclasses import dataclass
from functools import lru_cache

import numpy as np
from numpy.typing import NDArray

from .settings import CameraTuning

PALETTE_STOPS = {
    "ironbow": [(0, 0, 10), (70, 0, 120), (200, 20, 60), (250, 120, 0), (255, 220, 40), (255, 255, 235)],
    "white_hot": [(0, 0, 0), (255, 255, 255)],
    "black_hot": [(255, 255, 255), (0, 0, 0)],
}
_META = re.compile(r"([A-Za-z_]+)\s*=\s*([^\s;,]+)")
_PGM = re.compile(rb"P5\s+(\d+)\s+(\d+)\s+(\d+)\s")


class FrameError(ValueError):
    """A frame that gives no temperatures."""


@dataclass(frozen=True)
class Thermogram:
    """Temperatures in °C, one per pixel (rows, columns), and how they were obtained."""

    temps: NDArray[np.float32]
    source: str  # radiometric or palette


def palette_lut(name: str, n: int = 256) -> NDArray[np.float64]:
    """The palette as n RGB colours from cold to hot."""
    stops = np.array(PALETTE_STOPS[name], dtype=np.float64)
    pos = np.linspace(0, 1, len(stops))
    v = np.linspace(0, 1, n)
    return np.stack([np.interp(v, pos, stops[:, c]) for c in range(3)], axis=1)


@lru_cache(maxsize=8)
def _cube(name: str) -> NDArray[np.float32]:
    """For each colour on a 32-level RGB cube, the nearest palette position (0..1)."""
    lut = palette_lut(name)
    levels = (np.arange(32) * 255 / 31).astype(np.float64)
    r, g, b = np.meshgrid(levels, levels, levels, indexing="ij")
    cube = np.stack([r.ravel(), g.ravel(), b.ravel()], axis=1)
    best = np.zeros(len(cube), dtype=np.int64)
    best_d = np.full(len(cube), np.inf)
    for i, c in enumerate(lut):
        d = ((cube - c) ** 2).sum(axis=1)
        better = d < best_d
        best[better], best_d[better] = i, d[better]
    return (best / (len(lut) - 1)).astype(np.float32).reshape(32, 32, 32)


def palette_fraction(rgb: NDArray[np.uint8], palette: str) -> NDArray[np.float32]:
    """Each pixel's position on the palette, 0 (cold) to 1 (hot)."""
    q = np.rint(rgb.astype(np.float32) * 31 / 255).astype(np.int64)
    out: NDArray[np.float32] = _cube(palette)[q[..., 0], q[..., 1], q[..., 2]]
    return out


def jpeg_comments(data: bytes) -> list[str]:
    """The text of a JPEG's comment (COM) segments."""
    out: list[str] = []
    i = 2
    while i + 4 <= len(data) and data[i] == 0xFF:
        marker = data[i + 1]
        if marker in (0xD9, 0xDA):
            break
        n = int.from_bytes(data[i + 2 : i + 4], "big")
        if marker == 0xFE:
            out.append(data[i + 4 : i + 2 + n].decode("utf-8", "replace"))
        i += 2 + n
    return out


def frame_meta(data: bytes) -> dict[str, str]:
    """key=value pairs from the frame's comments (min, max, palette)."""
    meta: dict[str, str] = {}
    for text in jpeg_comments(data):
        for k, v in _META.findall(text):
            meta[k.lower()] = v
    return meta


def _span(meta: dict[str, str], cam: CameraTuning) -> tuple[float, float]:
    lo, hi = meta.get("min") or meta.get("tmin"), meta.get("max") or meta.get("tmax")
    if lo is not None and hi is not None:
        try:
            a, b = float(lo), float(hi)
        except ValueError:
            a = b = 0.0
        if b > a:
            if meta.get("unit", "c").lower() == "k":
                a, b = a - 273.15, b - 273.15
            return a, b
    if cam.span_c is not None:
        return cam.span_c
    raise FrameError("palette frame without a temperature span: no min/max in the frame and no span_c in settings")


def _pgm(data: bytes) -> NDArray[np.float64]:
    m = _PGM.match(data)
    if not m:
        raise FrameError("not a binary PGM")
    w, h, maxval = int(m[1]), int(m[2]), int(m[3])
    wide = maxval > 255
    need = w * h * (2 if wide else 1)
    body = data[m.end() : m.end() + need]
    if len(body) < need:
        raise FrameError("PGM shorter than its header says")
    return np.frombuffer(body, dtype=">u2" if wide else "u1").reshape(h, w).astype(np.float64)


def decode(data: bytes, cam: CameraTuning) -> Thermogram:
    """The frame's temperatures; FrameError when it gives none."""
    from PIL import Image, UnidentifiedImageError

    if cam.input != "palette" and data[:2] == b"P5":
        raw = _pgm(data)
        return Thermogram((raw * cam.scale + cam.offset).astype(np.float32), "radiometric")
    try:
        img = Image.open(io.BytesIO(data))
        img.load()
    except (UnidentifiedImageError, OSError) as e:
        raise FrameError(f"not an image: {e}") from e
    if cam.input != "palette" and img.mode in ("I;16", "I;16B", "I;16L", "I", "F"):
        arr = np.array(img)
        if arr.dtype.kind == "f":
            return Thermogram(arr.astype(np.float32), "radiometric")
        return Thermogram((arr.astype(np.float64) * cam.scale + cam.offset).astype(np.float32), "radiometric")
    if cam.input == "radiometric":
        raise FrameError(f"expected a radiometric frame, got an {img.mode} image")
    meta = frame_meta(data) if data[:2] == b"\xff\xd8" else {}
    palette = meta.get("palette", cam.palette)
    if palette not in PALETTE_STOPS:
        palette = cam.palette
    lo, hi = _span(meta, cam)
    frac = median3(palette_fraction(np.asarray(img.convert("RGB")), palette))
    return Thermogram((lo + frac * (hi - lo)).astype(np.float32), "palette")


def median3(a: NDArray[np.float32]) -> NDArray[np.float32]:
    """A 3 × 3 median, which removes the JPEG ringing around hot edges that would otherwise read as hotter pixels."""
    p = np.pad(a, 1, mode="edge")
    h, w = a.shape
    stack = np.stack([p[i : i + h, j : j + w] for i in range(3) for j in range(3)])
    out: NDArray[np.float32] = np.median(stack, axis=0).astype(np.float32)
    return out


def encode_palette_jpeg(temps: NDArray[np.float32], lo: float, hi: float, palette: str = "ironbow") -> bytes:
    """A palette JPEG of the temperatures with its span in a comment, as a camera would send it (tests, samples)."""
    from PIL import Image

    lut = palette_lut(palette).astype(np.uint8)
    idx = np.clip(np.rint((temps - lo) / (hi - lo) * 255), 0, 255).astype(np.int64)
    buf = io.BytesIO()
    Image.fromarray(lut[idx]).save(buf, format="JPEG", quality=95)
    jpg = buf.getvalue()
    text = f"kal-thermal palette={palette} min={lo:g} max={hi:g}".encode()
    seg = b"\xff\xfe" + (len(text) + 2).to_bytes(2, "big") + text
    return jpg[:2] + seg + jpg[2:]
