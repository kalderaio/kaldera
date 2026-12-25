"""Instrument correction to ground displacement, and the Amax measurement on it."""

from __future__ import annotations

import numpy as np
from obspy import Inventory, Stream, Trace, UTCDateTime

METHOD_RESPONSE = "disp-amax-v1"
METHOD_SENSITIVITY = "disp-sens-v1"


def has_stages(inv: Inventory, tr: Trace) -> bool:
    """Whether the metadata carries response stages for this trace (not just an overall sensitivity)."""
    try:
        resp = inv.get_response(tr.id, tr.stats.starttime)
    except Exception:
        return False
    return bool(resp.response_stages)


def displacement(st: Stream, inv: Inventory, pre_filt: list[float], water_level: float) -> tuple[Stream, str]:
    """Ground displacement in metres, and the method used. All traces of st use the same method."""
    out = st.copy()
    out.detrend("demean")
    out.taper(max_percentage=0.05, type="cosine")
    if all(has_stages(inv, tr) for tr in out):
        out.remove_response(inventory=inv, output="DISP", pre_filt=pre_filt, water_level=water_level)
        return out, METHOD_RESPONSE
    for tr in out:
        nyq = tr.stats.sampling_rate / 2
        tr.filter("bandpass", freqmin=pre_filt[1], freqmax=min(pre_filt[2], 0.9 * nyq), corners=4, zerophase=True)
        # ObsPy's remove_sensitivity needs response stages too; the overall sensitivity is all there is here.
        sens = inv.get_response(tr.id, tr.stats.starttime).instrument_sensitivity
        if sens is None or not sens.value:
            raise ValueError(f"{tr.id}: the metadata has no sensitivity")
        tr.data = tr.data / sens.value
    out.integrate()
    out.detrend("demean")
    return out, METHOD_SENSITIVITY


def amax_um(tr: Trace, begin: UTCDateTime, end: UTCDateTime) -> float | None:
    """Half the peak-to-peak displacement in [begin, end], in micrometres; None without data there."""
    seg = tr.slice(begin, end)
    if seg.stats.npts < 2:
        return None
    data = np.asarray(seg.data, dtype=np.float64)
    return float((data.max() - data.min()) / 2 * 1e6)
