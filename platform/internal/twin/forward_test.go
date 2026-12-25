package twin

import (
	"math"
	"testing"
)

func near(t *testing.T, what string, got, want, rel float64) {
	t.Helper()
	if math.Abs(got-want) > rel*math.Abs(want)+1e-12 {
		t.Errorf("%s: got %.6g, want %.6g", what, got, want)
	}
}

// The check values of Okada (1985), table 2, case 2: x=2, y=3, d=4, dip 70°, L=3, W=2, unit slip, μ=λ.
func TestOkadaCheckValues(t *testing.T) {
	dip := 70 * math.Pi / 180
	cases := []struct {
		name       string
		u1, u2, u3 float64
		want       [3]float64
	}{
		{"strike slip", 1, 0, 0, [3]float64{-8.689e-3, -4.298e-3, -2.747e-3}},
		{"dip slip", 0, 1, 0, [3]float64{-4.682e-3, -3.527e-2, -3.564e-2}},
		{"tensile", 0, 0, 1, [3]float64{-2.660e-4, 1.056e-2, 3.214e-3}},
	}
	for _, c := range cases {
		ux, uy, uz := okadaLocal(2, 3, 4, dip, 3, 2, c.u1, c.u2, c.u3)
		near(t, c.name+" ux", ux, c.want[0], 2e-3)
		near(t, c.name+" uy", uy, c.want[1], 2e-3)
		near(t, c.name+" uz", uz, c.want[2], 2e-3)
	}
}

// A small horizontal sill opening by dv is a point crack: uz = 3·dv·d³ / (2π·R⁵).
func TestOkadaSmallSillIsAPointCrack(t *testing.T) {
	const depth, side, opening = 2000.0, 20.0, 1.0
	dv := side * side * opening
	f := Rect{E: 0, N: 0, Depth: depth, StrikeDeg: 30, DipDeg: 0, Length: side, Width: side, Opening: opening}
	for _, r := range []float64{0, 1000, 3000} {
		_, _, uz := okada(f, r, 0)
		R := math.Hypot(r, depth)
		near(t, "uplift", uz, 3*dv*math.Pow(depth, 3)/(2*math.Pi*math.Pow(R, 5)), 1e-3)
	}
}

// A vertical strike-slip fault moves the two sides in opposite directions along strike.
func TestOkadaStrikeSlipIsAntisymmetric(t *testing.T) {
	f := Rect{Depth: 3000, StrikeDeg: 0, DipDeg: 90, Length: 4000, Width: 2000, StrikeSlip: 1}
	_, nE, _ := okada(f, 1500, 0)
	_, nW, _ := okada(f, -1500, 0)
	near(t, "mirror", nE, -nW, 1e-9)
	if nE == 0 {
		t.Error("strike slip moved nothing")
	}
}

// The deformation service's preferred source predicts these velocities; the same source here gives the same numbers.
func TestMogiMatchesTheDeformationService(t *testing.T) {
	e, n := toLocal(100.4368, -7.5462, 100.4457, -7.5407)
	ue, un, uu := mogi(-107, -376, 2054, 2390340, e, n)
	near(t, "ve", ue*1000, -44.14, 0.01)
	near(t, "vn", un*1000, -11.69, 0.02)
	near(t, "vu", uu*1000, 103.61, 0.01)
	if tilt := mogiTilt(0, 0, 2000, 1e6, 1000, 0); tilt <= 0 {
		t.Errorf("inflation tilts the ground down and away: %g", tilt)
	}
}

func TestMisfit(t *testing.T) {
	obs := []stationFit{
		{Observed: &Vel{VE: 10, VN: 0, VU: 20, SE: 2, SN: 2, SU: 4}, Predicted: Vel{VE: 10, VN: 0, VU: 20}},
		{Observed: &Vel{VE: 0, VN: 10, VU: 10, SE: 2, SN: 2, SU: 4}, Predicted: Vel{VE: 0, VN: 8, VU: 14}},
	}
	m := misfit(obs, 4)
	if m.Stations != 2 || m.WRMS <= 0 || m.VarianceReduction >= 1 || m.VarianceReduction < 0.8 {
		t.Fatalf("%+v", m)
	}
	if m.ChiSquaredReduced != (1+1)/2.0 {
		t.Errorf("chi2r: %g", m.ChiSquaredReduced)
	}
	if m := misfit(nil, 4); m.Stations != 0 || m.WRMS != 0 {
		t.Errorf("no observations: %+v", m)
	}
}
