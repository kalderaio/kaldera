"""Reference values for the analyst's tools: ObsPy's TauP, rotation, geodetics, polarisation and beachball code, and
SciPy's Welch spectrum.

Run offline where ObsPy is installed: python tools_ref.py > tools-obspy.json
"""
import json
import pathlib
import tempfile

import numpy as np
from obspy import Stream, Trace, UTCDateTime
from obspy.geodetics import gps2dist_azimuth, kilometers2degrees
from obspy.imaging.beachball import aux_plane
from obspy.signal.polarization import flinn
from obspy.signal.rotate import rotate2zne, rotate_ne_rt
from obspy.taup import TauPyModel
from obspy.taup.taup_create import build_taup_model
from scipy.signal import welch

rng = np.random.default_rng(21)

# First P arrivals in a layered model whose fastest shallow interface is the "moho", so TauP names its head wave Pn.
LAYERS = [(0.0, 2.5), (2.0, 3.8), (5.0, 5.2), (12.0, 7.0)]
rows = []
for (top, vp), bottom in zip(LAYERS, [2.0, 5.0, 12.0, 2891.0], strict=True):
    if top == 12.0:
        rows.append("mantle")
    rows += [f"{z} {vp} {vp / 1.73:.4f} 2.7" for z in (top, bottom)]
rows += ["outer-core", "2891.0 8.0 0.0 9.9", "5149.5 10.3 0.0 12.1", "inner-core", "5149.5 11.0 3.5 12.7", "6371.0 11.2 3.6 13.0"]
arrivals = []
with tempfile.TemporaryDirectory() as d:
    nd = pathlib.Path(d) / "layers.nd"
    nd.write_text("\n".join(rows) + "\n")
    build_taup_model(str(nd), d, verbose=False)
    model = TauPyModel(str(pathlib.Path(d) / "layers.npz"))
    for depth in (1.0, 3.5, 8.0):
        for dist in (0.5, 2.0, 5.0, 10.0, 20.0, 60.0, 90.0):
            got = model.get_travel_times(depth, kilometers2degrees(dist), ["p", "P", "Pn"])
            if got:
                a = min(got, key=lambda x: x.time)
                arrivals.append({"depth": depth, "dist": dist, "phase": a.name, "time": round(a.time, 5), "takeoff": round(a.takeoff_angle % 180, 4)})

n, e = rng.normal(0, 1, 40), rng.normal(0, 1, 40)
rotation = []
for ba in (0.0, 37.0, 141.5, 260.0):
    r, t = rotate_ne_rt(n, e, ba)
    rotation.append({"ba": ba, "r": r.tolist(), "t": t.tolist()})
h1, h2 = rng.normal(0, 1, 40), rng.normal(0, 1, 40)
z, rn, re = rotate2zne(np.zeros(40), 0, -90, h1, 23.0, 0, h2, 118.0, 0)
horizontals = {"az1": 23.0, "az2": 118.0, "h1": h1.tolist(), "h2": h2.tolist(), "n": rn.tolist(), "e": re.tolist()}

geodetics = []
for lat, lon in ((-7.50, 100.50), (-7.60, 100.40), (-7.40, 100.446), (-7.541, 100.30), (-7.9, 100.9)):
    dist, az, _ = gps2dist_azimuth(-7.541, 100.446, lat, lon)
    geodetics.append({"lat": lat, "lon": lon, "km": dist / 1000, "az": az})

planes = []
for _ in range(20):
    p = [float(rng.uniform(0, 360)), float(rng.uniform(5, 85)), float(rng.uniform(-175, 175))]
    planes.append({"plane": p, "aux": [float(v) for v in aux_plane(*p)]})

k = np.arange(400) / 100
s = np.sin(2 * np.pi * 3 * k) * np.exp(-(((k - 2) / 0.8) ** 2))
baz, inc = np.radians(217.0), np.radians(38.0)
zne = [s * np.cos(inc), -s * np.sin(inc) * np.cos(baz), -s * np.sin(inc) * np.sin(baz)]
zne = [np.round(c + 0.05 * rng.normal(0, 1, len(k)), 6) for c in zne]
st = Stream([Trace(c, header={"sampling_rate": 100.0, "starttime": UTCDateTime(0), "channel": "HH" + x}) for c, x in zip(zne, "ZNE", strict=True)])
az, incidence, rect, plan = flinn(st)
polarization = {"z": zne[0].tolist(), "n": zne[1].tolist(), "e": zne[2].tolist(), "azimuth": az, "incidence": incidence, "rectilinearity": rect, "planarity": plan}

x = np.round(200 * np.sin(2 * np.pi * 4.2 * np.arange(3000) / 100) + 50 * rng.normal(0, 1, 3000) + 700)
f, psd = welch(x, 100.0, nperseg=512)
spectrum = {"x": x.astype(int).tolist(), "rate": 100, "nperseg": 512, "f": f.tolist(), "psd": [float("%.7g" % v) for v in psd]}
print(json.dumps({"layers": LAYERS, "arrivals": arrivals, "n": n.tolist(), "e": e.tolist(), "rotation": rotation, "horizontals": horizontals, "geodetics": geodetics, "planes": planes, "polarization": polarization, "welch": spectrum}, separators=(",", ":")))
