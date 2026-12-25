"""ObsPy reads the platform's StationXML export with every stage type intact.

Reads the golden export of the round-trip test (platform/internal/fdsnws/testdata/observatory.golden.xml) and checks
stage types, stage gains, decimation, sensitivity and the instrument polynomial. Skips without ObsPy.

    pytest scripts/test/conformance/test_stationxml_obspy.py
"""

from pathlib import Path

import pytest

obspy = pytest.importorskip("obspy")

GOLDEN = Path(__file__).resolve().parents[3] / "platform/internal/fdsnws/testdata/observatory.golden.xml"


@pytest.fixture(scope="module")
def inventory():
    return obspy.read_inventory(str(GOLDEN), format="STATIONXML")


def channel(inv, code, location):
    sel = inv.select(network="XX", station="KAWA", location=location, channel=code)
    return sel[0][0][0]


def stage_types(cha):
    return [type(s).__name__ for s in cha.response.response_stages]


def test_networks_comments_operators(inventory):
    net = inventory[0]
    assert net.code == "XX"
    assert len(net.comments) == 1 and net.comments[0].authors[0].emails == ["ayu.lestari@example.org"]
    assert net.operators[0].agency == "Example Volcano Observatory"
    sta = net.select(station="KAWA")[0]
    assert sta.site.country == "Indonesia"
    assert sta.comments[0].end_effective_time is not None
    assert sta.equipments[0].serial_number == "TB2-0451"


def test_broadband_cascade(inventory):
    cha = channel(inventory, "HHZ", "00")
    assert stage_types(cha) == [
        "PolesZerosResponseStage",
        "CoefficientsTypeResponseStage",
        "FIRResponseStage",
        "CoefficientsTypeResponseStage",
        "FIRResponseStage",
        "FIRResponseStage",
    ]
    stages = cha.response.response_stages
    assert stages[0].stage_gain == pytest.approx(754.3)
    assert len(stages[0].poles) == 11 and len(stages[0].zeros) == 6
    assert stages[1].stage_gain == pytest.approx(400000)
    assert [s.decimation_factor for s in stages[1:]] == [1, 3, 4, 5, 1]
    assert [s.decimation_input_sample_rate for s in stages[1:]] == [6000, 6000, 2000, 500, 100]
    assert stages[3].decimation_correction == pytest.approx(0.0015)
    assert len(stages[3].numerator) == 7
    assert stages[2].symmetry == "EVEN" and stages[4].symmetry == "ODD"
    s = cha.response.instrument_sensitivity
    assert s.value == pytest.approx(301720000) and s.input_units == "M/S" and s.output_units == "COUNTS"
    assert s.value == pytest.approx(stages[0].stage_gain * stages[1].stage_gain, rel=1e-12)
    assert cha.sensor.serial_number == "1033" and len(cha.sensor.calibration_dates) == 2
    assert cha.comments[0].subject == "orientation"


def test_infrasound_gain_and_iir(inventory):
    cha = channel(inventory, "HDF", "10")
    assert stage_types(cha) == [
        "PolesZerosResponseStage",
        "ResponseStage",
        "CoefficientsTypeResponseStage",
        "CoefficientsTypeResponseStage",
    ]
    stages = cha.response.response_stages
    assert stages[1].stage_gain == pytest.approx(10)
    assert len(stages[3].denominator) == 2
    assert cha.response.instrument_sensitivity.value == pytest.approx(1.6e6)


def test_polynomial(inventory):
    cha = channel(inventory, "LKI", "00")
    assert stage_types(cha) == ["PolynomialResponseStage", "CoefficientsTypeResponseStage"]
    poly = cha.response.response_stages[0]
    assert [float(c) for c in poly.coefficients] == pytest.approx([-50, 100, 0.0125])
    assert poly.maximum_error == pytest.approx(0.05)
    overall = cha.response.instrument_polynomial
    assert overall is not None and overall.input_units == "DEGC"
    assert [float(c) for c in overall.coefficients] == pytest.approx([-50, 0.00025])
