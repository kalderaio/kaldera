"""The real GNSS path: hourly RINEX joined into a day, products from a mirror, PRIDE PPP-AR run and read."""

from __future__ import annotations

import gzip
import math
import os
import stat
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import pytest

from deformation import rinex
from deformation.pride import (
    PrideEngine,
    PrideError,
    antex_name,
    fix_rate,
    parse_constraints,
    parse_pos,
    parse_residuals,
)
from deformation.products import (
    KINDS,
    TABLES,
    ProductMirror,
    ProductSet,
    gps_week,
    mirror_layout,
    product_name,
)

FIXTURES = Path(__file__).parent / "fixtures" / "pride"
DAY = date(2026, 10, 14)

HEADER = """\
     3.04           OBSERVATION DATA    M                   RINEX VERSION / TYPE
ST01                                                        MARKER NAME
4501480             SEPT POLARX5        5.3.0               REC # / TYPE / VERS
1441112501          TRM57971.00     NONE                    ANT # / TYPE
 -2200000.0000  5950000.0000  -830000.0000                  APPROX POSITION XYZ
G    4 C1C L1C C2W L2W                                      SYS / # / OBS TYPES
    30.000                                                  INTERVAL
  2026    10    14    {hh:02d}    00    0.0000000     GPS         TIME OF FIRST OBS
                                                            END OF HEADER
"""


def epoch_block(t: datetime) -> str:
    sec = t.second + t.microsecond / 1e6
    head = f"> {t.year:4d} {t.month:02d} {t.day:02d} {t.hour:02d} {t.minute:02d}{sec:11.7f}  0  2\n"
    sats = "".join(f"G{p:02d}  22000000.000   115000000.000 7  22000003.000    89600000.000 6\n" for p in (5, 12))
    return head + sats


def hourly(hour: int, start: datetime | None = None, count: int = 120, header: str = HEADER) -> bytes:
    t0 = start or datetime(DAY.year, DAY.month, DAY.day, hour, tzinfo=timezone.utc)
    body = "".join(epoch_block(t0 + timedelta(seconds=30 * k)) for k in range(count))
    return (header.format(hh=hour) + body).encode()


# --- RINEX ---------------------------------------------------------------------------------------------------------


def test_join_daily_orders_hours_and_fixes_first_obs() -> None:
    files = [(datetime(2026, 10, 14, h, tzinfo=timezone.utc), hourly(h)) for h in (5, 2, 3)]
    out = rinex.join_daily(files, DAY)
    assert out is not None
    text = out.decode()
    assert rinex.count_epochs(out) == 360
    assert "  2026    10    14     2     0    0.0000000     GPS         TIME OF FIRST OBS" in text
    assert "  2026    10    14     5    59   30.0000000     GPS         TIME OF LAST OBS" in text
    epochs = [ln for ln in text.splitlines() if ln.startswith(">")]
    assert epochs == sorted(epochs)
    assert text.count("END OF HEADER") == 1


def test_join_daily_drops_duplicates_and_other_days() -> None:
    late = datetime(2026, 10, 13, 23, 30, tzinfo=timezone.utc)
    files = [
        (datetime(2026, 10, 13, 23, tzinfo=timezone.utc), hourly(23, start=late, count=120)),  # 30 min each side
        (datetime(2026, 10, 14, 0, tzinfo=timezone.utc), hourly(0)),  # overlaps the previous file's second half
        (datetime(2026, 10, 14, 23, tzinfo=timezone.utc), hourly(23, count=140)),  # runs past midnight
    ]
    out = rinex.join_daily(files, DAY)
    assert out is not None
    assert rinex.count_epochs(out) == 120 + 120  # 00:00-00:59:30 once, 23:00-23:59:30
    assert "> 2026 10 13" not in out.decode() and "> 2026 10 15" not in out.decode()


def test_join_daily_reads_gzip() -> None:
    files = [(datetime(2026, 10, 14, 1, tzinfo=timezone.utc), gzip.compress(hourly(1)))]
    out = rinex.join_daily(files, DAY)
    assert out is not None and rinex.count_epochs(out) == 120


def test_join_daily_leaves_out_files_with_other_observation_types() -> None:
    other = HEADER.replace("G    4 C1C L1C C2W L2W", "G    4 C1C L1C C5Q L5Q")
    files = [
        (datetime(2026, 10, 14, 1, tzinfo=timezone.utc), hourly(1)),
        (datetime(2026, 10, 14, 2, tzinfo=timezone.utc), hourly(2, header=other)),
    ]
    out = rinex.join_daily(files, DAY)
    assert out is not None and rinex.count_epochs(out) == 120


def test_demo_stub_files_give_nothing() -> None:
    stub = (
        b"     3.04           OBSERVATION DATA    M                   RINEX VERSION / TYPE\n"
        b"                                                            END OF HEADER\n"
        b"> simulated hour 20262870300\n"
    )
    files = [(datetime(2026, 10, 14, h, tzinfo=timezone.utc), stub) for h in range(3)]
    assert rinex.join_daily(files, DAY) is None
    assert rinex.join_daily([], DAY) is None
    assert rinex.join_daily([(datetime(2026, 10, 14, tzinfo=timezone.utc), b"\x00garbage")], DAY) is None
    assert rinex.count_epochs(stub) == 0


def test_header_info() -> None:
    info = rinex.header_info(hourly(1))
    assert info == {
        "marker": "ST01",
        "receiver": "SEPT POLARX5",
        "antenna": "TRM57971.00     NONE",
        "approx_xyz": (-2200000.0, 5950000.0, -830000.0),
        "interval_s": 30.0,
    }


# --- products ------------------------------------------------------------------------------------------------------


def make_mirror(root: Path, day: date, tiers: tuple[str, ...], tables: bool = True) -> None:
    for tier in tiers:
        for kind, rel in mirror_layout(day)[tier].items():
            if kind in TABLES and not tables:
                continue
            p = root / rel
            p.parent.mkdir(parents=True, exist_ok=True)
            text = f"{tier} {p.name}\n".encode()
            p.write_bytes(text if kind in TABLES else gzip.compress(text))


def test_mirror_layout_names() -> None:
    lay = mirror_layout(DAY)
    assert gps_week(DAY) == 2440
    assert lay["rapid"]["orbits"] == "whu/phasebias/2026/orbit/WUM0MGXRAP_20262870000_01D_05M_ORB.SP3.gz"
    assert lay["rapid"]["clocks"] == "whu/phasebias/2026/clock/WUM0MGXRAP_20262870000_01D_30S_CLK.CLK.gz"
    assert lay["rapid"]["biases"] == "whu/phasebias/2026/bias/WUM0MGXRAP_20262870000_01D_01D_OSB.BIA.gz"
    assert lay["final"]["attitude"] == "wcc/2440/WCC0OPSFIN_20262870000_01D_30S_ATT.OBX.gz"
    assert lay["final"]["nav"] == "gps/data/daily/2026/287/26p/BRDC00IGS_R_20262870000_01D_MN.rnx.gz"
    assert lay["final"]["leap.sec"] == "whu/phasebias/table/leap.sec"
    assert set(lay["rapid"]) == set(lay["final"]) == {*KINDS, "nav", *TABLES}


def test_mirror_prefers_final_and_decompresses(tmp_path: Path) -> None:
    make_mirror(tmp_path / "m", DAY, ("rapid", "final"))
    mirror = ProductMirror(f"file://{tmp_path / 'm'}", tmp_path / "cache")
    best = mirror.best(DAY)
    assert best is not None and best.tier == "final"
    assert (best.orbits, best.clocks, best.biases) == ("final", "final", "final (OSB)")
    assert best.source == "Wuhan combination centre (WCC), local mirror"
    assert best.files["leap.sec"].read_text() == "final leap.sec\n"
    orb = best.files["orbits"]
    assert orb.name == product_name(DAY, "final", "orbits") and orb.read_text() == f"final {orb.name}.gz\n"
    assert best.files["nav"].name == "BRDC00IGS_R_20262870000_01D_MN.rnx"


def test_mirror_falls_back_to_rapid_and_none(tmp_path: Path) -> None:
    make_mirror(tmp_path / "m", DAY, ("rapid",), tables=False)
    mirror = ProductMirror(f"file://{tmp_path / 'm'}", tmp_path / "cache")
    assert mirror.get(DAY, "final") is None
    rapid = mirror.best(DAY)
    assert rapid is not None and rapid.tier == "rapid" and rapid.biases == "rapid (OSB)"
    assert "leap.sec" not in rapid.files  # without the mirror's tables, the installed ones are used
    assert mirror.best(DAY + timedelta(days=1)) is None


def test_mirror_takes_final_products_from_their_own_host(tmp_path: Path) -> None:
    calls: list[str] = []

    def fetch(url: str) -> bytes:
        calls.append(url)
        return gzip.compress(b"x")

    mirror = ProductMirror("ftp://rapid.example.org/pub", tmp_path, fetch=fetch, final_url="https://final.example.org")
    final = mirror.get(DAY, "final")
    assert final is not None and final.source == "Wuhan combination centre (WCC), final.example.org"
    assert "https://final.example.org/wcc/2440/WCC0OPSFIN_20262870000_01D_05M_ORB.SP3.gz" in calls
    assert "ftp://rapid.example.org/pub/gps/data/daily/2026/287/26p/BRDC00IGS_R_20262870000_01D_MN.rnx.gz" in calls


def test_mirror_uses_cache_and_hides_credentials(tmp_path: Path) -> None:
    calls: list[str] = []

    def fetch(url: str) -> bytes:
        calls.append(url)
        return gzip.compress(b"x")

    mirror = ProductMirror("https://user:secret@products.example.org/pub/", tmp_path, fetch=fetch)
    first = mirror.get(DAY, "rapid")
    assert first is not None and first.source == "Wuhan University (WUM), products.example.org"
    assert calls[0] == "https://user:secret@products.example.org/pub/" + mirror_layout(DAY)["rapid"]["orbits"]
    n = len(calls)
    assert mirror.get(DAY, "rapid") is not None and len(calls) == n


# --- PRIDE output --------------------------------------------------------------------------------------------------


def test_parse_pos_reference_solution() -> None:
    pos = parse_pos((FIXTURES / "pos_2020001_abmf").read_text())
    assert pos.name == "abmf" and pos.nobs == 86121
    assert pos.xyz == pytest.approx((2919785.79086, -5383744.95943, 1774604.85992))
    s0 = 0.25137654985454e01
    assert pos.cov[0][0] == pytest.approx(0.44535648859891e-08 * s0**2)
    assert pos.cov[2][1] == pos.cov[1][2] == pytest.approx(-0.36630922505163e-08 * s0**2)
    sx = math.sqrt(pos.cov[0][0])
    assert 1e-4 < sx < 1e-3  # sub-millimetre formal sigma, as PRIDE reports for a 24 h static day


def test_parse_pos_without_solution() -> None:
    text = (FIXTURES / "pos_2020001_abmf").read_text().split("END OF HEADER")[0] + "END OF HEADER\n"
    with pytest.raises(PrideError):
        parse_pos(text)


def test_parse_residuals() -> None:
    text = (FIXTURES / "res_2020001_abmf").read_text()
    res = parse_residuals(text)
    body = text.split("END OF HEADER", 1)[1].splitlines()
    phases = [float(ln.split()[1]) for ln in body if ln[:1] in "GRECJ" and len(ln.split()) > 3]
    assert res.epochs == 3
    assert res.rms_mm == pytest.approx(math.sqrt(sum(p * p for p in phases) / len(phases)) * 1000)
    assert 2 < res.rms_mm < 15
    assert res.satellites == len({ln.split()[0] for ln in body if ln[:1] in "GRECJ" and len(ln.split()) > 3})


def test_fix_rate_from_constraints() -> None:
    cst = parse_constraints((FIXTURES / "cst_2020001_abmf").read_text())
    assert cst == {"G": (311, 310, 301), "E": (129, 129, 129), "C2": (4, 4, 3), "C3": (94, 94, 82)}
    assert fix_rate(cst) == pytest.approx((301 + 129 + 3 + 82) / (311 + 129 + 4 + 94))
    assert fix_rate({}) == 0.0


# --- the engine, with a stand-in pdp3 ------------------------------------------------------------------------------

FAKE_PDP3 = """#!/bin/bash
readonly OFFLINE=NO
readonly VERSION_NUM="3.2.13"
[ "$OFFLINE" == "YES" ] || { echo "would download"; exit 3; }
mode="$FAKE_MODE"
cfg="" site="" obs=""
while [ $# -gt 0 ]; do
  case "$1" in
    -cfg) cfg="$2"; shift ;;
    -n) site="$2"; shift ;;
    -s|-e) shift 2 ;;
    -m|-sys|-i) shift ;;
    *) obs="$1" ;;
  esac
  shift
done
cp "$cfg" "$FAKE_SEEN/config"
ls "$(dirname "$obs")" > "$FAKE_SEEN/rinex"
ls "$(grep '^Product directory' "$cfg" | sed 's/.*= //')" > "$FAKE_SEEN/products"
cat "$(grep '^Table directory' "$cfg" | sed 's/.*= //')leap.sec" > "$FAKE_SEEN/leap"
echo "$@" > /dev/null
case "$mode" in
  sleep) sleep 30 ;;
  fail) echo "error: PrepareProducts: no satellite orbit product"; echo "processing failed"; exit 0 ;;
  crash) echo "segmentation fault"; exit 139 ;;
esac
d="$(pwd)/2026/287"; mkdir -p "$d"; s=$(echo "$site" | tr A-Z a-z)
cp "$FAKE_FIX/pos_2020001_abmf" "$d/pos_2026287_$s"
cp "$FAKE_FIX/res_2020001_abmf" "$d/res_2026287_$s"
cp "$FAKE_FIX/cst_2020001_abmf" "$d/cst_2026287_$s"
echo done
"""

TEMPLATE = """\
Interval               = Default
Table directory        = Default
Product directory      = Default
Satellite orbit        = Default
Satellite clock        = Default
ERP                    = Default
Quaternions            = Default
Code/phase bias        = Default
+Station used
 xxxx X  XXX 9000
-Station used
"""


@pytest.fixture
def engine(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> tuple[PrideEngine, Path, ProductSet]:
    bin_dir, tables, seen = tmp_path / "bin", tmp_path / "table", tmp_path / "seen"
    for d in (bin_dir, tables, seen):
        d.mkdir()
    for name in ("pdp3", "spp", "tedit", "lsq", "redig", "arsig", "get_ctrl", "sp3orb", "otl", "mhm"):
        p = bin_dir / name
        p.write_text(FAKE_PDP3 if name == "pdp3" else "#!/bin/sh\n")
        p.chmod(p.stat().st_mode | stat.S_IEXEC)
    for t in ("file_name", "leap.sec", "sat_parameters", "oceanload", "orography_ell", "gpt3_1.grd"):
        (tables / t).write_text("x")
    (tables / "config_template").write_text(TEMPLATE)
    make_mirror(tmp_path / "m", DAY, ("rapid",))
    products = ProductMirror(f"file://{tmp_path / 'm'}", tmp_path / "cache").get(DAY, "rapid")
    assert products is not None
    monkeypatch.setenv("FAKE_SEEN", str(seen))
    monkeypatch.setenv("FAKE_FIX", str(FIXTURES))
    monkeypatch.setenv("FAKE_MODE", "ok")
    return PrideEngine(bin_dir, tables, tmp_path / "work", timeout_s=10), seen, products


def test_engine_solves_offline_with_mirror_products(engine: tuple[PrideEngine, Path, ProductSet]) -> None:
    eng, seen, products = engine
    assert eng.available() and eng.version() == "3.2.13"
    out = eng.solve("ST01", DAY, hourly(1), products)
    assert out.xyz == pytest.approx((2919785.79086, -5383744.95943, 1774604.85992))
    assert out.fix_rate == pytest.approx(515 / 538)
    assert out.epochs == 3 and out.engine_version == "3.2.13"
    cfg = (seen / "config").read_text()
    assert "Satellite orbit        = WUM0MGXRAP_20262870000_01D_05M_ORB.SP3" in cfg
    assert "Code/phase bias        = WUM0MGXRAP_20262870000_01D_01D_OSB.BIA" in cfg
    assert "Interval               = 30" in cfg
    assert (seen / "rinex").read_text().split() == ["brdm2870.26p", "st012870.26o"]
    assert len((seen / "products").read_text().split()) == len(KINDS)
    assert (seen / "leap").read_text() == "rapid leap.sec\n"  # the mirror's table, not the installed one
    assert not list((eng.work_root).iterdir())  # the work directory is removed


CLK_HEAD = (
    "     3.00           C                   M                   RINEX VERSION / TYPE\n"
    "G PANDA-LSQ         IGS20_2438.ATX                          SYS / PCVS APPLIED\n"
    "                                                            END OF HEADER\n"
)


def test_antex_name() -> None:
    assert antex_name(CLK_HEAD) == "igs20_2438.atx"
    assert antex_name(CLK_HEAD.replace("IGS20_2438.ATX", "IGSR3_2135.ATX")) == "igsR3_2135.atx"
    assert antex_name("                                                            END OF HEADER\n") is None


def test_engine_links_the_named_or_nearest_antex(engine: tuple[PrideEngine, Path, ProductSet], tmp_path: Path) -> None:
    eng, _, products = engine
    products.files["clocks"].write_text(CLK_HEAD)
    assert eng.table_dir is not None
    with pytest.raises(PrideError, match=r"igs20_2438\.atx"):
        eng.solve("ST01", DAY, hourly(1), products)
    for week in (2317, 2437, 2447):
        (eng.table_dir / f"igs20_{week}.atx").write_text(str(week))
    assert eng.solve("ST01", DAY, hourly(1), products).antex == "igs20_2437.atx"
    eng.antex_dir = tmp_path / "antex"
    eng.antex_dir.mkdir()
    (eng.antex_dir / "igs20_2438.atx").write_text("2438")
    assert eng.solve("ST01", DAY, hourly(1), products).antex == "igs20_2438.atx"


def test_engine_reports_failure_with_the_output_tail(
    engine: tuple[PrideEngine, Path, ProductSet], monkeypatch: pytest.MonkeyPatch
) -> None:
    eng, _, products = engine
    monkeypatch.setenv("FAKE_MODE", "fail")
    with pytest.raises(PrideError, match="no satellite orbit product"):
        eng.solve("ST01", DAY, hourly(1), products)
    monkeypatch.setenv("FAKE_MODE", "crash")
    with pytest.raises(PrideError, match="exited with 139"):
        eng.solve("ST01", DAY, hourly(1), products)


def test_engine_times_out(engine: tuple[PrideEngine, Path, ProductSet], monkeypatch: pytest.MonkeyPatch) -> None:
    eng, _, products = engine
    eng.timeout_s = 1
    monkeypatch.setenv("FAKE_MODE", "sleep")
    with pytest.raises(PrideError, match="timed out"):
        eng.solve("ST01", DAY, hourly(1), products)


def test_engine_unavailable_and_incomplete_products(
    engine: tuple[PrideEngine, Path, ProductSet], tmp_path: Path
) -> None:
    eng, _, products = engine
    assert not PrideEngine(tmp_path / "nowhere", None, tmp_path / "w").available()
    with pytest.raises(PrideError, match="not installed"):
        PrideEngine(tmp_path / "nowhere", None, tmp_path / "w").solve("ST01", DAY, b"", products)
    partial = ProductSet(DAY, "rapid", "x", "rapid", "rapid", "rapid (OSB)", {"orbits": products.files["orbits"]})
    with pytest.raises(PrideError, match="products missing"):
        eng.solve("ST01", DAY, hourly(1), partial)


# --- a real day, when PRIDE PPP-AR and the sample are installed (scripts/tools/pride-sample.sh) ---

SAMPLE = Path(os.environ.get("DEFORMATION_PRIDE_SAMPLE", "/nonexistent"))
# JOG2 (IGS reference station, DOMES 23109M002): the a priori position of its IGS site log, m.
JOG2_XYZ = (-2200208.0871, 5924895.6273, -855929.2334)


@pytest.mark.skipif(
    not os.environ.get("DEFORMATION_PRIDE_BIN") or not (SAMPLE / "obs").is_dir(),
    reason="needs DEFORMATION_PRIDE_BIN, DEFORMATION_PRIDE_TABLES and DEFORMATION_PRIDE_SAMPLE",
)
@pytest.mark.parametrize("tier", ["rapid", "final"])
def test_real_day(tier: str, tmp_path: Path) -> None:
    obs_gz = next((SAMPLE / "obs").glob("JOG2*_MO.crx.gz"))
    obs = rinex.decode(obs_gz.read_bytes()).encode("latin-1")
    day = rinex.join_daily([(datetime(2026, 10, 14, tzinfo=timezone.utc), obs)], DAY)
    assert day is not None and rinex.count_epochs(day) > 2500
    products = ProductMirror(f"file://{(SAMPLE / 'mirror').resolve()}", tmp_path / "cache").get(DAY, tier)  # type: ignore[arg-type]
    if products is None:
        pytest.skip(f"the sample mirror has no {tier} products")
    eng = PrideEngine(
        Path(os.environ["DEFORMATION_PRIDE_BIN"]),
        Path(os.environ["DEFORMATION_PRIDE_TABLES"]),
        tmp_path / "work",
        antex_dir=SAMPLE / "antex",
    )
    out = eng.solve("JOG2", DAY, day, products)
    print(f"{tier}: {out.xyz} fix {out.fix_rate:.3f} rms {out.rms_mm:.1f} mm sats {out.satellites} epochs {out.epochs}")
    assert math.dist(out.xyz, JOG2_XYZ) < 0.5
    assert out.fix_rate > 0.7 and 3 < out.rms_mm < 20 and out.satellites > 20 and out.epochs > 2500
