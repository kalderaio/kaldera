"""Compare our StationXML responses with ObsPy's own reading of the same SeisComP inventory.

    python -I scripts/test/conformance/check_responses.py INVENTORY.scml STATION.xml

For every channel epoch in STATION.xml it finds the same epoch in ObsPy's conversion of INVENTORY.scml and checks:
the overall sensitivity, the number and kind of stages, every stage gain, the decimation of digital stages, and the
full complex response evaluated at frequencies from 0.01 Hz to 0.4 of the sample rate. Exits 1 on any difference.
Needs ObsPy.
"""

import sys
import warnings

import numpy as np
from obspy import read_inventory

warnings.simplefilter("ignore")
sc = read_inventory(sys.argv[1], format="SC3ML")
ours = read_inventory(sys.argv[2], format="STATIONXML")

checked, failures = 0, []
for net in ours:
    for sta in net:
        for cha in sta:
            sel = sc.select(network=net.code, station=sta.code, location=cha.location_code, channel=cha.code,
                            time=cha.start_date)
            ref = [c for n in sel for s in n for c in s if c.start_date == cha.start_date]
            nslc = f"{net.code}.{sta.code}.{cha.location_code}.{cha.code} {cha.start_date.date}"
            if len(ref) != 1:
                failures.append(f"{nslc}: {len(ref)} matching epochs in ObsPy's reading")
                continue
            a, b = cha.response, ref[0].response
            problems = []
            if not np.isclose(a.instrument_sensitivity.value, b.instrument_sensitivity.value, rtol=1e-12):
                problems.append(f"sensitivity {a.instrument_sensitivity.value} vs {b.instrument_sensitivity.value}")
            if [type(s).__name__ for s in a.response_stages] != [type(s).__name__ for s in b.response_stages]:
                problems.append(f"stages {[type(s).__name__ for s in a.response_stages]} vs "
                                f"{[type(s).__name__ for s in b.response_stages]}")
            else:
                for sa, sb in zip(a.response_stages, b.response_stages):
                    if not np.isclose(sa.stage_gain, sb.stage_gain, rtol=1e-12):
                        problems.append(f"stage {sa.stage_sequence_number} gain {sa.stage_gain} vs {sb.stage_gain}")
                    for attr in ("decimation_input_sample_rate", "decimation_factor", "decimation_delay", "decimation_correction"):
                        va, vb = getattr(sa, attr), getattr(sb, attr)
                        if (va is None) != (vb is None) or (va is not None and not np.isclose(float(va), float(vb), rtol=1e-12)):
                            problems.append(f"stage {sa.stage_sequence_number} {attr} {va} vs {vb}")
                freqs = np.logspace(-2, np.log10(0.4 * cha.sample_rate), 40)
                ra = a.get_evalresp_response_for_frequencies(freqs, output="DEF")
                rb = b.get_evalresp_response_for_frequencies(freqs, output="DEF")
                worst = float(np.max(np.abs(ra - rb) / np.abs(rb)))
                if worst > 1e-9:
                    problems.append(f"evaluated response differs by up to {worst:.2e} (relative)")
            checked += 1
            if problems:
                failures.append(nslc + ": " + "; ".join(problems))

for f in failures:
    print("MISMATCH", f)
print(f"checked {checked} channel epochs, {len(failures)} with differences")
sys.exit(1 if failures or checked == 0 else 0)
