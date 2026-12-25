package dsp

import (
	"encoding/json"
	"math"
	"os"
	"testing"
)

func maxAbs(x []float64) float64 {
	m := 0.0
	for _, v := range x {
		m = math.Max(m, math.Abs(v))
	}
	return m
}

// The filters match SciPy's butter(..., output="sos") with sosfilt to within 1e-9 of the output's peak. The sections
// themselves differ from SciPy's in order and in how the zeros are spread, so only the cascade's output is compared.
func TestButterworthMatchesSciPy(t *testing.T) {
	var ref struct {
		X     []float64 `json:"x"`
		Cases []struct {
			Name    string    `json:"name"`
			Btype   string    `json:"btype"`
			Order   int       `json:"order"`
			Wn      []float64 `json:"wn"`
			Fs      float64   `json:"fs"`
			Sosfilt []float64 `json:"sosfilt"`
		} `json:"cases"`
	}
	b, err := os.ReadFile("../../../contracts/testdata/dsp/butterworth.json")
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(b, &ref); err != nil {
		t.Fatal(err)
	}
	for _, c := range ref.Cases {
		sp := Spec{Order: c.Order}
		switch c.Btype {
		case "bandpass":
			sp.Kind, sp.Low, sp.High = Bandpass, c.Wn[0], c.Wn[1]
		case "highpass":
			sp.Kind, sp.Low = Highpass, c.Wn[0]
		case "lowpass":
			sp.Kind, sp.High = Lowpass, c.Wn[0]
		}
		sos, err := Design(sp, c.Fs)
		if err != nil {
			t.Fatal(c.Name, err)
		}
		// Whole signal at once, and in uneven pieces with kept state: both must match.
		whole := append([]float64(nil), ref.X...)
		NewFilter(sos).Process(whole)
		pieces := append([]float64(nil), ref.X...)
		f := NewFilter(sos)
		for i := 0; i < len(pieces); {
			j := min(len(pieces), i+37+i%11)
			f.Process(pieces[i:j])
			i = j
		}
		tol := 1e-9 * maxAbs(c.Sosfilt)
		for i := range c.Sosfilt {
			if d := math.Abs(whole[i] - c.Sosfilt[i]); d > tol {
				t.Fatalf("%s: sample %d = %g, SciPy %g", c.Name, i, whole[i], c.Sosfilt[i])
			}
			if pieces[i] != whole[i] {
				t.Fatalf("%s: piecewise filtering differs at %d", c.Name, i)
			}
		}
	}
}

func TestParseSpec(t *testing.T) {
	for in, want := range map[string]Spec{
		"bp:0.5:15": {Bandpass, 4, 0.5, 15},
		"hp:1":      {Highpass, 4, 1, 0},
		"lp:10":     {Lowpass, 4, 0, 10},
	} {
		got, err := ParseSpec(in)
		if err != nil || got != want {
			t.Errorf("%s: %+v %v", in, got, err)
		}
	}
	for _, bad := range []string{"", "bp:15:1", "bp:1", "hp:-1", "lp:x", "notch:5", "hp:NaN"} {
		if _, err := ParseSpec(bad); err == nil {
			t.Errorf("%q accepted", bad)
		}
	}
	if _, err := Design(Spec{Kind: Lowpass, Order: 4, High: 60}, 100); err == nil {
		t.Error("a corner above Nyquist was accepted")
	}
}
