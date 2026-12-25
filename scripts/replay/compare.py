"""Run the platform's detector, locator, magnitude and RSAM calculations on the replay's data and compare them with the
published catalogue. It imports the services' own code and reads files, so no database or running platform is needed.

    scripts/tools/build-location-tools.sh                  # once: NonLinLoc, for the locations
    python scripts/replay/compare.py [--only STEP ...] [--workers N]

Each step writes .state/replay/results/<step>.json; report.md in the same folder is made from the ones present.
"""

from __future__ import annotations

import argparse
import json
import math
import os
import sys
import time
from bisect import bisect_left
from collections import Counter
from collections.abc import Callable, Sequence
from concurrent.futures import ProcessPoolExecutor
from datetime import UTC, datetime
from functools import cache, partial
from itertools import pairwise
from pathlib import Path
from typing import Any

import dataset as ds
import numpy as np
from catalogue import KM_PER_DEG, Quake, load
from obspy import Inventory, Stream, Trace, UTCDateTime, read, read_inventory

for _part in ("platform/sdk/python", *(f"services/{s}" for s in ("detector", "locator", "magnitude", "rsam"))):
    sys.path.insert(0, str(ds.ROOT / _part))

os.environ.setdefault("LOCATOR_TOOLS", str(ds.ROOT / "bin" / "location-tools"))

from detector import VolcanoDetectors  # noqa: E402
from kaldera import NoDataError, steady  # noqa: E402
from locator.config import Volcano, from_volcano  # noqa: E402
from locator.geometry import Station  # noqa: E402
from locator.locate import Pick, locate  # noqa: E402
from locator.nonlinloc import Locator, find_tools, network, travel_times  # noqa: E402
from magnitude.measure import clipped as flat_topped  # noqa: E402
from magnitude.measure import measure  # noqa: E402
from rsam.compute import minute_values  # noqa: E402

Json = dict[str, Any]

WARM_UP = 600.0  # the detector's filters and averages settle over this long before a worker's share begins
START_S = 3.0  # a detection this close to an event's first P is the event's own
PICK_S = 1.0  # a trigger this close to an analyst's P on the same station is the same arrival
SHIFTS = (-47.0, -31.0, 31.0, 47.0)  # the catalogue moved in time: what would match by chance
ML_WINDOW = 10.0  # seconds measured from the origin time; the swarm's events follow each other closely
WITH_DISTANCE = "ML, distance corrected"
ML_DISTANCE = {"a": 1.11, "b": 0.00189}  # Hutton and Boore (1987)
RAIL, RAIL_SHARE = 0.9, 0.02  # a minute is clipped when this share of its samples is this near the largest excursion


HOURS = np.arange(ds.START.timestamp, ds.END.timestamp + 1, 3600.0)


# Reading the files


def waveforms(station: str, start: UTCDateTime, end: UTCDateTime) -> Stream:
    """A station's vertical channel in [start, end] as the archive gave it: gaps and rates untouched."""
    st = Stream()
    for a, b in ds.blocks():
        path = ds.waveform_file(station, a)
        if a <= end and b >= start and path.exists():
            st += read(str(path), starttime=start, endtime=end)
    return st


@cache
def inventory(station: str) -> Inventory:
    """A station's metadata."""
    return read_inventory(str(ds.DATA / "stations" / f"{station}.xml"))


def stations() -> dict[str, Station]:
    """The stations as the locator takes them."""
    out = {}
    for s in ds.STATIONS:
        m = inventory(s)[0][0]
        code = f"{ds.NETWORK}_{s}"
        out[code] = Station(code, m.latitude, m.longitude, m.elevation)
    return out


class Files:
    """The two calls the magnitude service makes to the platform, answered from the downloaded files."""

    def get_waveforms(self, _net: str, sta: str, _loc: str, _cha: str, start: UTCDateTime, end: UTCDateTime) -> Stream:
        """As the client's."""
        st = waveforms(sta, start, end)
        if not st:
            raise NoDataError("no data")
        return st

    def get_stations(self, *, station: str, **_: str) -> Inventory:
        """As the client's."""
        return inventory(station)


# Small statistics


def summary(values: Sequence[float]) -> Json:
    """Count, median and spread (1.4826 times the median absolute deviation), and the 10th and 90th percentiles."""
    if not len(values):
        return {"n": 0}
    x = np.asarray(values, dtype=float)
    mid = float(np.median(x))
    p10, p90 = np.percentile(x, [10, 90])
    out = {"median": mid, "spread": 1.4826 * float(np.median(np.abs(x - mid))), "p10": float(p10), "p90": float(p90)}
    return {"n": len(x)} | {k: round(v, 3) for k, v in out.items()}


def nearest(sorted_times: Sequence[float], t: float) -> float:
    """The signed difference to the nearest time in the list (list minus t); infinity for an empty list."""
    i = bisect_left(sorted_times, t)
    near = [sorted_times[j] - t for j in (i - 1, i) if 0 <= j < len(sorted_times)]
    return min(near, key=abs, default=math.inf)


# Detection


def detect(span: tuple[float, float]) -> Json:
    """The network events starting in the span, and every station trigger in it, from one-second records in time order
    across stations: what the detector gets from SeedLink."""
    first, last = span
    detectors = VolcanoDetectors()
    detectors.apply({"replay": ds.volcano()})
    pieces: list[tuple[float, Trace]] = []
    for s in ds.STATIONS:
        for tr in waveforms(s, UTCDateTime(first - WARM_UP), UTCDateTime(last + WARM_UP)):
            t0, rate = tr.stats.starttime.timestamp, tr.stats.sampling_rate
            step = round(rate)
            for i in range(0, tr.stats.npts, step):
                piece = Trace(tr.data[i : i + step])
                piece.stats.update({"network": ds.NETWORK, "station": s, "channel": tr.stats.channel})
                piece.stats.sampling_rate = rate
                piece.stats.starttime = UTCDateTime(t0 + i / rate)
                pieces.append((t0 + i / rate, piece))
    pieces.sort(key=lambda p: p[0])
    events: list[Json] = []
    triggers: list[tuple[str, float]] = []
    for _, piece in pieces:
        for _, ev in detectors.feed(piece):
            own = [(t.sid.split("_")[1], t.on) for t in ev["triggers"]]
            triggers += own
            if first <= ev["time"] < last:
                events.append({"time": ev["time"], "duration": ev["duration"], "picks": own})
        triggers += [(t.sid.split("_")[1], t.on) for _, lone in detectors.take_lone() for t in lone]
    onsets = [t for _, w in detectors.watches.values() for t in w.shared if first <= t < last]
    return {"events": events, "triggers": [t for t in triggers if first <= t[1] < last], "onsets": onsets}


def match(quakes: list[Quake], events: list[Json], shift: float = 0.0) -> Counter[str]:
    """How many published events have a detection of their own (each detection counts for one event, the earliest it
    fits), only lie inside a longer one, or have none."""
    starts = sorted(e["time"] for e in events)
    out: Counter[str] = Counter()
    i = 0
    for q in sorted(quakes, key=lambda q: q.first_p):
        t = q.first_p + shift
        while i < len(starts) and starts[i] < t - START_S:
            i += 1
        if i < len(starts) and starts[i] <= t + START_S:
            out["own"] += 1
            i += 1
        elif any(e["time"] <= t <= e["time"] + e["duration"] for e in events):
            out["inside"] += 1
        else:
            out["missed"] += 1
    return out


def step_detect(quakes: list[Quake], pool: ProcessPoolExecutor, workers: int) -> Json:
    """Detections and trigger times against the published events and P picks."""
    edges = np.linspace(ds.START.timestamp, ds.END.timestamp, workers + 1)
    parts = list(pool.map(detect, pairwise(edges.tolist())))
    events = [e for p in parts for e in p["events"]]
    by_station: dict[str, list[float]] = {s: [] for s in ds.STATIONS}
    for s, t in sorted((t for p in parts for t in p["triggers"]), key=lambda t: t[1]):
        by_station[s].append(t)
    chance = [match(quakes, events, s) for s in SHIFTS]
    bands = {}
    for name, lo, hi in (("below 0", -9.0, 0.0), ("0 to 0.5", 0.0, 0.5), ("0.5 and above", 0.5, 9.0)):
        bands[name] = match([q for q in quakes if q.ml is not None and lo <= q.ml < hi], events)
    picks = {}
    for s, times in by_station.items():
        # An event can have a P on each component of a station; its first is the one a trigger should match.
        firsts_here = [
            min((p.time for p in q.phases if p.station == s and p.phase == "P"), default=None) for q in quakes
        ]
        d = [nearest(times, t) for t in firsts_here if t is not None]
        picks[s] = {"analyst": len(d), "triggers": len(times)} | summary([x for x in d if abs(x) <= PICK_S])
    firsts = [q.first_p for q in quakes]
    return {
        "published": len(quakes),
        "detected": len(events),
        "without_published": sum(abs(nearest(firsts, e["time"])) > START_S for e in events),
        "match": match(quakes, events),
        "chance_own": round(sum(c["own"] for c in chance) / len(chance)),
        "by_magnitude": bands,
        "picks": picks,
        "onsets_per_hour": np.histogram([t for p in parts for t in p["onsets"]], HOURS)[0].tolist(),
        "published_per_hour": np.histogram(firsts, HOURS)[0].tolist(),
        "events": events,
    }


# Location


def picks_of(q: Quake) -> list[Pick]:
    """The analysts' picks as the locator takes them."""
    return [
        Pick(
            f"{ds.NETWORK}_{p.station}",
            ds.sid(p.station, p.channel),
            p.phase,
            datetime.fromtimestamp(p.time, UTC),
            p.sigma,
        )
        for p in q.phases
    ]


@cache
def locator() -> tuple[Locator, Volcano, dict[str, Station]]:
    """NonLinLoc, the volcano's settings and the stations, once per process."""
    v = from_volcano(ds.volcano())
    assert v is not None
    return Locator(ds.DATA / "grids", find_tools()), v, stations()


def locate_one(picks: list[Pick]) -> Json:
    """The origin in the layered model and in the default half-space; None where the locator gives none."""
    loc, v, sta = locator()
    layered = loc.locate(picks, sta, v)
    half = locate(picks, sta, v.settings)
    return {"layered": layered and layered["origin"], "half_space": half and half["origin"]}


def offsets(quakes: list[Quake], origins: list[Json | None]) -> Json:
    """Our locations minus the published ones."""
    east, north, depth, epi, dt, within = [], [], [], [], [], 0
    for q, o in zip(quakes, origins, strict=True):
        if o is None:
            continue
        e = (o["longitude"] - q.longitude) * KM_PER_DEG * math.cos(math.radians(q.latitude))
        n = (o["latitude"] - q.latitude) * KM_PER_DEG
        east.append(e)
        north.append(n)
        epi.append(math.hypot(e, n))
        depth.append(o["depth_km"] - q.depth_km)
        dt.append(UTCDateTime(o["time"]).timestamp - q.time)
        within += epi[-1] <= 2 * o["semi_major_km"] and abs(depth[-1]) <= 2 * o["depth_uncertainty_km"]
    named = {"epicentre_km": epi, "east_km": east, "north_km": north, "depth_km": depth, "time_s": dt}
    return {"events": len(quakes), "located": len(epi), "within_2_sigma": within} | {
        k: summary(v) for k, v in named.items()
    }


def step_locate(quakes: list[Quake], pool: ProcessPoolExecutor, workers: int) -> Json:
    """Locations from the analysts' picks, and from the detector's own when that step has run."""
    loc, v, sta = locator()
    travel_times(v, network(v, sta), loc.cache, loc.tools)  # the grids, before the workers need them
    found = list(pool.map(locate_one, [picks_of(q) for q in quakes], chunksize=8))
    out: Json = {k: offsets(quakes, [f[k] for f in found]) for k in ("layered", "half_space")}
    many = [i for i, q in enumerate(quakes) if len({p.station for p in q.phases}) >= 6]
    out["layered_six_stations"] = offsets([quakes[i] for i in many], [found[i]["layered"] for i in many])
    earlier = ds.DATA / "results" / "detect.json"
    if earlier.exists():
        pairs = []
        starts = [q.first_p for q in quakes]
        for e in json.loads(earlier.read_text())["events"]:
            d = nearest(starts, e["time"])
            if abs(d) <= START_S:
                pairs.append((quakes[bisect_nearest(starts, e["time"] + d)], e))
        automatic = [
            [Pick(f"{ds.NETWORK}_{s}", ds.sid(s), "P", datetime.fromtimestamp(t, UTC)) for s, t in e["picks"]]
            for _, e in pairs
        ]
        auto = pool.map(locate_one, automatic, chunksize=8)
        out["automatic"] = offsets([q for q, _ in pairs], [a["layered"] for a in auto])
    return out


def bisect_nearest(sorted_times: Sequence[float], t: float) -> int:
    """The index of the time nearest t."""
    i = bisect_left(sorted_times, t)
    return min((j for j in (i - 1, i) if 0 <= j < len(sorted_times)), key=lambda j: abs(sorted_times[j] - t))


# Magnitude


def magnitude_one(q: Quake, distance: Json | None = None) -> Json:
    """The service's measurement of one published event, at its published location."""
    ev = {
        "time": str(UTCDateTime(q.time)),
        "duration_s": ML_WINDOW,
        "type": "VT",
        "version": 1,
        "picks": [
            {"sid": ds.sid(p.station), "phase": p.phase, "time": str(UTCDateTime(p.time))}
            for p in q.phases
            if p.phase == "P"
        ],
        "origin": {"latitude": q.latitude, "longitude": q.longitude, "depth_km": q.depth_km},
    }
    try:
        # The files answer the only two calls measure makes.
        volcano = ds.volcano()
        if distance:
            volcano["magnitude"]["ml_distance"] = distance
        m = measure(Files(), ev, volcano, {})
    except Exception as e:  # a failure is a result here
        return {"error": f"{type(e).__name__}: {e}"[:160]}
    by_type = {x["type"]: x["value"] for x in m.get("magnitudes") or []}
    return {"ML": by_type.get("ML"), "Md": by_type.get("Md"), "snr": [a.get("snr") for a in m["amplitudes"]]}


def step_magnitude(quakes: list[Quake], pool: ProcessPoolExecutor, workers: int) -> Json:
    """ML and Md against the published ML. The ML constant is a setting each observatory determines, so what is
    tested is the scatter and the slope; the offset gives the constant this network would need."""
    known = [q for q in quakes if q.ml is not None]
    got = list(pool.map(magnitude_one, known, chunksize=8))
    corrected = pool.map(partial(magnitude_one, distance=ML_DISTANCE), known, chunksize=8)
    got = [{**g, WITH_DISTANCE: c.get("ML")} for g, c in zip(got, corrected, strict=True)]
    out: Json = {"events": len(known), "errors": Counter(g["error"] for g in got if "error" in g)}
    for kind in ("ML", WITH_DISTANCE, "Md"):
        pairs = [
            (q.ml, g[kind]) for q, g in zip(known, got, strict=True) if g.get(kind) is not None and q.ml is not None
        ]
        if len(pairs) < 3:
            out[kind] = {"n": len(pairs)}
            continue
        x, y = np.array(pairs).T
        slope = float(np.std(y) / np.std(x) * np.sign(np.corrcoef(x, y)[0, 1]))  # neither axis is without error
        out[kind] = {
            "difference": summary(y - x),
            "slope": round(slope, 2),
            "correlation": round(float(np.corrcoef(x, y)[0, 1]), 2),
        }
    return out


# RSAM


def rsam_one(station: str) -> Json:
    """RSAM per minute, the minutes in which the channel is near its largest excursion, and those cut off flat."""
    st = waveforms(station, ds.START, ds.END)
    steady(st).merge(method=-1)
    minutes = int((ds.END - ds.START) // 60)
    values = minute_values(list(st), ds.START, minutes, st[0].stats.sampling_rate)
    middle = float(np.median(np.concatenate([tr.data[::50] for tr in st])))
    rail = max(float(np.abs(tr.data - middle).max()) for tr in st)
    clipped = set()
    for tr in st:
        at = np.flatnonzero(np.abs(tr.data - middle) >= RAIL * rail)
        offset = tr.stats.starttime - ds.START
        n = Counter(((at / tr.stats.sampling_rate + offset) // 60).astype(int).tolist())
        clipped |= {m for m, k in n.items() if k >= RAIL_SHARE * 60 * tr.stats.sampling_rate}
    marked = 0
    for m in range(minutes):  # the quality control service's rule, which the console's RSAM graph marks
        t0 = ds.START + m * 60
        marked += any(flat_topped(tr.slice(t0, t0 + 60).data) for tr in st if tr.stats.endtime > t0)
    return {"values": values, "minutes": minutes, "clipped": sorted(clipped), "marked": marked}


def step_rsam(quakes: list[Quake], pool: ProcessPoolExecutor, workers: int) -> Json:
    """RSAM through the swarm and the first explosion."""
    boom = int((ds.EXPLOSION - ds.START) // 60)
    out: Json = {
        "published_per_hour": np.bincount([int((q.time - ds.START.timestamp) // 3600) for q in quakes]).tolist()
    }
    for s, r in zip(ds.STATIONS, pool.map(rsam_one, ds.STATIONS), strict=True):
        v = r["values"]
        quiet = [v[m] for m in range(boom - 30, boom - 2) if m in v]
        loud = {m: v[m] for m in range(boom - 2, boom + 30) if m in v}
        row: Json = {
            "minutes": len(v),
            "of": r["minutes"],
            "clipped_minutes": len(r["clipped"]),
            "marked_minutes": r["marked"],
            "hourly": [
                round(float(np.median(h))) if (h := [v[m] for m in range(i * 60, i * 60 + 60) if m in v]) else None
                for i in range(r["minutes"] // 60)
            ],
        }
        if quiet and loud:
            before = float(np.median(quiet))
            rise = next((m for m in sorted(loud) if loud[m] > 3 * before), None)
            row |= {
                "before": round(before),
                "peak": max(loud.values()),
                "peak_ratio": round(max(loud.values()) / max(before, 1), 1),
                "rise_minutes_after": None if rise is None else rise - boom,
            }
        out[s] = row
    return out


# Report


def cells(*values: object) -> str:
    """A table row."""
    return "| " + " | ".join("-" if v is None else str(v) for v in values) + " |"


def report(results: Json) -> str:
    """The results as Markdown."""
    out = [
        "# Replay against the published catalogue",
        "",
        f"{str(ds.START)[:16]} to {str(ds.END)[:16]} UTC, {len(ds.STATIONS)} stations.",
    ]
    if d := results.get("detect"):
        m = d["match"]
        out += ["", "## Detection", "", f"{d['published']} published events, {d['detected']} detections.", ""]
        out += [cells("Published events", "Own detection", "Inside another", "Missed"), "|---|---|---|---|"]
        for name, c in {"all": m, **{f"ML {k}": v for k, v in d["by_magnitude"].items()}}.items():
            out.append(cells(name, *(c.get(k, 0) for k in ("own", "inside", "missed"))))
        out += ["", f"By chance about {d['chance_own']} would have a detection within {START_S:g} s of their first P."]
        out += [f"{d['without_published']} detections start more than {START_S:g} s from any published event.", ""]
        out += [cells("Station", "Analyst P", "Triggered", "Median (s)", "Spread (s)"), "|---|---|---|---|---|"]
        out += [cells(s, p["analyst"], p["n"], p.get("median"), p.get("spread")) for s, p in d["picks"].items()]
        out += [
            "",
            "Sudden onsets shared by the stations in each hour, which the swarm notice counts, and published events:",
            "",
        ]
        out += [cells(*d["onsets_per_hour"]), "|---" * len(d["onsets_per_hour"]) + "|", cells(*d["published_per_hour"])]
    if loc := results.get("locate"):
        out += ["", "## Location", "", "Ours minus published: median (spread), km and seconds.", ""]
        head = ("Picks, model", "Located", "Within 2 sigma", "Epicentre", "East", "North", "Depth", "Time")
        out += [cells(*head), "|---" * len(head) + "|"]
        for k, r in loc.items():
            keys = ("epicentre_km", "east_km", "north_km", "depth_km", "time_s")
            nums = [f"{r[x]['median']} ({r[x]['spread']})" if r[x]["n"] else None for x in keys]
            out.append(cells(k.replace("_", " "), f"{r['located']} of {r['events']}", r["within_2_sigma"], *nums))
    if g := results.get("magnitude"):
        out += ["", "## Magnitude", "", f"{g['events']} events with a published ML."]
        out += [f"Failed ({n} events): {e}" for e, n in g["errors"].items()]
        out += ["", cells("Type", "Events", "Median difference", "Spread", "Slope", "Correlation"), "|---" * 6 + "|"]
        for k in ("ML", WITH_DISTANCE, "Md"):
            r = g[k]
            f = r.get("difference") or {"n": r.get("n", 0)}
            out.append(cells(k, f["n"], f.get("median"), f.get("spread"), r.get("slope"), r.get("correlation")))
    if a := results.get("rsam"):
        out += ["", "## RSAM", "", "Counts. The rise is the first minute over three times the half hour before.", ""]
        columns = (
            "Station",
            "Minutes",
            "Near its limit",
            "Marked clipped",
            "Before",
            "Peak",
            "Ratio",
            "Rise (min after 06:38)",
        )
        out += [cells(*columns), "|---" * len(columns) + "|"]
        for s in ds.STATIONS:
            r = a[s]
            shown = ("before", "peak", "peak_ratio", "rise_minutes_after")
            out.append(
                cells(
                    s,
                    f"{r['minutes']} of {r['of']}",
                    r["clipped_minutes"],
                    r["marked_minutes"],
                    *(r.get(k) for k in shown),
                )
            )
    return "\n".join(out) + "\n"


STEPS: dict[str, Callable[[list[Quake], ProcessPoolExecutor, int], Json]] = {
    "detect": step_detect,
    "locate": step_locate,
    "magnitude": step_magnitude,
    "rsam": step_rsam,
}


def quiet() -> None:
    """Drop what a worker's C libraries print (evalresp warns at every response). Python errors still arrive."""
    os.dup2(os.open(os.devnull, os.O_WRONLY), 2)


def main() -> None:
    """Run the steps and write the report."""
    p = argparse.ArgumentParser(description=(__doc__ or "").split("\n")[0])
    p.add_argument("--only", nargs="+", choices=list(STEPS), default=list(STEPS))
    p.add_argument("--workers", type=int, default=4)
    a = p.parse_args()
    folder: Path = ds.DATA / "results"
    folder.mkdir(parents=True, exist_ok=True)
    quakes = load()
    with ProcessPoolExecutor(a.workers, initializer=quiet) as pool:
        for name in [s for s in STEPS if s in a.only]:
            began = time.monotonic()
            (folder / f"{name}.json").write_text(json.dumps(STEPS[name](quakes, pool, a.workers), indent=1))
            print(f"{name}: {time.monotonic() - began:.0f} s", file=sys.stderr)
    done = {s: json.loads(f.read_text()) for s in STEPS if (f := folder / f"{s}.json").exists()}
    text = report(done)
    (folder / "report.md").write_text(text)
    print(text)


if __name__ == "__main__":
    main()
