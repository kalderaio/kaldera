#!/usr/bin/env python3
"""Development only: backfill sample state-of-health history into ClickHouse's qc_soh before the first real reading.

The demo's simulated stations start reporting when the stack starts, so a fresh demo has hours of history and the
twin cannot forecast. This writes SOH_SEED_DAYS (14) of sample readings per station, every 10 minutes, ending where
the station's real readings begin and joining their values. Stations named in SOH_SEED_DECLINING (comma separated)
get a battery that loses SOH_SEED_DECLINE_V (0.06) volts a day. A station that already has a week of history is left
alone, so running it again does nothing.

Environment: CLICKHOUSE_URL, CLICKHOUSE_USER, CLICKHOUSE_PASSWORD (as for the services).
"""

import base64
import json
import math
import os
import random
import sys
import time
import urllib.parse
import urllib.request
from datetime import UTC, datetime, timedelta

URL = os.environ.get("CLICKHOUSE_URL", "http://localhost:18123")
AUTH = base64.b64encode(
    f"{os.environ.get('CLICKHOUSE_USER', 'default')}:{os.environ.get('CLICKHOUSE_PASSWORD', '')}".encode()
).decode()
DAYS = int(os.environ.get("SOH_SEED_DAYS", "14"))
DECLINING = {s for s in os.environ.get("SOH_SEED_DECLINING", "").split(",") if s}
DECLINE_V = float(os.environ.get("SOH_SEED_DECLINE_V", "0.06"))
STEP = timedelta(minutes=10)


def query(sql: str, body: bytes | None = None) -> str:
    req = urllib.request.Request(
        URL + "/?query=" + urllib.parse.quote(sql), data=body, headers={"Authorization": "Basic " + AUTH}
    )
    with urllib.request.urlopen(req, timeout=30) as res:
        return res.read().decode()


def first_readings() -> dict[str, dict]:
    rows = query(
        "SELECT station, min(at) AS first, argMin(battery_v, at) AS battery_v, argMin(temperature_c, at) AS temperature_c, "
        "argMin(mass_pos, at) AS mass_pos FROM qc_soh GROUP BY station FORMAT JSONEachRow"
    )
    return {r["station"]: r for r in map(json.loads, rows.splitlines())}


def wait_for_stations(timeout_s: int = 300) -> dict[str, dict]:
    """Waits until stations report and their number stops growing for a minute."""
    deadline, last, stable_since = time.time() + timeout_s, -1, time.time()
    seen: dict[str, dict] = {}
    while time.time() < deadline:
        try:
            seen = first_readings()
        except OSError:
            seen = {}
        if len(seen) != last:
            last, stable_since = len(seen), time.time()
        elif seen and time.time() - stable_since >= 60:
            return seen
        time.sleep(10)
    return seen


def solar(t: datetime) -> float:
    """Charge above the night level, 0 at night and 1 at noon (local solar time taken as UTC+7)."""
    h = (t.hour + 7 + t.minute / 60) % 24
    return max(0.0, math.sin(math.pi * (h - 6) / 12)) if 6 <= h <= 18 else 0.0


def series(station: str, first: dict) -> list[dict]:
    end = datetime.fromisoformat(first["first"]).replace(tzinfo=UTC)
    rng = random.Random(station)
    slope = -DECLINE_V if station.split("_")[-1] in DECLINING or station in DECLINING else 0.0
    battery, temp = first["battery_v"], first["temperature_c"]
    mass = first["mass_pos"] or {}
    rows, t = [], end - timedelta(days=DAYS)
    while t < end:
        days_before = (end - t).total_seconds() / 86400
        row = {
            "station": station,
            "at": t.strftime("%Y-%m-%d %H:%M:%S.000"),
            "mass_pos": {k: round(v + rng.gauss(0, 0.3), 1) for k, v in mass.items()},
        }
        if battery is not None:
            row["battery_v"] = round(
                battery - slope * days_before + 0.5 * (solar(t) - solar(end)) + rng.gauss(0, 0.02), 2
            )
        if temp is not None:
            row["temperature_c"] = round(temp + 4 * (solar(t) - solar(end)) + rng.gauss(0, 0.3), 1)
        rows.append(row)
        t += STEP
    return rows


def main() -> int:
    stations = wait_for_stations()
    if not stations:
        print("seed-soh-history: no station has reported; nothing seeded", file=sys.stderr)
        return 1
    week_ago = datetime.now(UTC) - timedelta(days=7)
    for station, first in sorted(stations.items()):
        if datetime.fromisoformat(first["first"]).replace(tzinfo=UTC) <= week_ago:
            continue
        rows = series(station, first)
        body = "\n".join(json.dumps(r) for r in rows).encode()
        query("INSERT INTO qc_soh (station, at, battery_v, temperature_c, mass_pos) FORMAT JSONEachRow", body)
        print(f"seed-soh-history: {station}: {len(rows)} sample readings over {DAYS} days")
    return 0


if __name__ == "__main__":
    sys.exit(main())
