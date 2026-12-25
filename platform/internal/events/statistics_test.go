package events

import (
	"math"
	"math/rand/v2"
	"slices"
	"testing"
	"time"
)

func TestBinIndex(t *testing.T) {
	for _, c := range []struct {
		m    float64
		want int
	}{{1.0, 10}, {1.04, 10}, {1.05, 11}, {0.15, 2}, {0.25, 3}, {1.149, 11}, {0, 0}, {-0.05, 0}, {-0.15, -1}, {-0.06, -1}, {2.35, 24}} {
		if got := binIndex(c.m); got != c.want {
			t.Errorf("binIndex(%g) = %d, want %d", c.m, got, c.want)
		}
	}
}

func binsOf(ms ...float64) []int {
	out := make([]int, len(ms))
	for i, m := range ms {
		out[i] = binIndex(m)
	}
	return out
}

func TestFMD(t *testing.T) {
	f := fmdOf(binsOf(0.8, 1.0, 1.0, 1.04, 1.26, 0.96))
	if !slices.Equal(f.Bins, []float64{0.8, 0.9, 1.0, 1.1, 1.2, 1.3}) || !slices.Equal(f.Counts, []int{1, 0, 4, 0, 0, 1}) ||
		!slices.Equal(f.Cumulative, []int{6, 5, 5, 1, 1, 1}) {
		t.Fatalf("%+v", f)
	}
	if e := fmdOf(nil); e.Bins == nil || len(e.Bins) != 0 {
		t.Fatalf("empty: %+v", e)
	}
}

func TestMcBin(t *testing.T) {
	for _, c := range []struct {
		bins []int
		want int
	}{{binsOf(1.0, 1.1, 1.1, 1.2), 13}, {binsOf(0.5, 0.5, 0.9, 0.9), 7}, {binsOf(2.0), 22}} {
		if got := mcBin(c.bins); got != c.want {
			t.Errorf("mcBin(%v) = %d, want %d", c.bins, got, c.want)
		}
	}
}

func TestAkiUtsuByHand(t *testing.T) {
	// mean 1.16, so b = log10(e) / (1.16 - 0.95); Σ(M - mean)² = 0.172 over n(n-1) = 20.
	b, sigma, a, n, ok := akiUtsu(binsOf(0.7, 1.0, 1.0, 1.1, 1.2, 1.5), 10)
	near := func(x, y float64) bool { return math.Abs(x-y) < 1e-9 }
	if !ok || n != 5 || !near(b, 2.0680689614440566) || !near(sigma, 0.9122357642425376) || !near(a, 2.7670389657800754) {
		t.Fatalf("b %v σ %v a %v n %d", b, sigma, a, n)
	}
	if _, _, _, _, ok := akiUtsu(binsOf(1.0), 10); ok {
		t.Fatal("one magnitude gives no b-value")
	}
}

// gr is a Gutenberg–Richter catalogue with the given b-value, complete from mMin (continuous magnitudes from
// mMin - 0.05, so that binning puts the smallest at mMin), one event a minute.
func gr(n int, b, mMin float64, seed uint64) []statEvent {
	r := rand.New(rand.NewPCG(seed, 1))
	t0 := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	out := make([]statEvent, n)
	for i := range out {
		m := mMin - binWidth/2 - math.Log10(1-r.Float64())/b
		e := 1e6 * float64(i%7+1)
		out[i] = statEvent{time: t0.Add(time.Duration(i) * time.Minute), typ: []string{"A", "B"}[i%2], magnitude: &m, energyJ: &e}
	}
	return out
}

func TestSyntheticBValue(t *testing.T) {
	st := statistics(gr(20000, 1.0, 1.0, 7), 1000, 500)
	if st.B == nil || math.Abs(*st.B-1.0) > 0.05 || *st.Mc != 1.2 || st.Count != 20000 || st.Reason != "" {
		t.Fatalf("b %v mc %v count %d reason %q", st.B, st.Mc, st.Count, st.Reason)
	}
	if *st.BUncertainty <= 0 || *st.BUncertainty > 0.05 || math.Abs(*st.A-(math.Log10(float64(st.NAboveMc))+*st.B**st.Mc)) > 1e-9 {
		t.Fatalf("σ %v a %v", *st.BUncertainty, *st.A)
	}
	if len(st.BSeries) != 39 {
		t.Fatalf("windows: %d", len(st.BSeries))
	}
	for _, p := range st.BSeries {
		if math.Abs(p.B-1.0) > 0.25 || p.Mc < 1.2 || p.Mc > 1.3 || p.N < minWindowAboveMc {
			t.Fatalf("window %+v", p)
		}
	}
	if last := st.BSeries[len(st.BSeries)-1]; !last.End.Equal(time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC).Add(19999 * time.Minute)) {
		t.Fatalf("the last window ends at the last event: %v", last.End)
	}
	if st.FMD.Cumulative[0] != 20000 || st.FMD.Bins[0] != 1.0 {
		t.Fatalf("fmd %v %v", st.FMD.Bins[:3], st.FMD.Cumulative[:3])
	}
}

func TestTooFewForB(t *testing.T) {
	st := statistics(gr(60, 1.0, 1.0, 3), 100, 10)
	if st.B != nil || st.A != nil || st.Mc == nil || st.NAboveMc >= minAboveMc || st.Reason == "" || len(st.BSeries) != 0 {
		t.Fatalf("%+v", st)
	}
	none := statistics([]statEvent{{time: time.Now(), typ: "A"}}, 100, 10)
	if none.Mc != nil || none.B != nil || none.Count != 0 || none.Reason == "" || none.FMD.Bins == nil {
		t.Fatalf("%+v", none)
	}
}

func TestEnergySeries(t *testing.T) {
	t0 := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	f := func(v float64) *float64 { return &v }
	evs := []statEvent{{time: t0, typ: "A", energyJ: f(4)}, {time: t0.Add(time.Second), typ: "B", energyJ: f(9)},
		{time: t0.Add(2 * time.Second), typ: "A"}, {time: t0.Add(3 * time.Second), typ: "A", energyJ: f(16)}}
	e := energySeries(evs, 10)
	if len(e.Times) != 3 || !slices.Equal(e.CumulativeJ["A"], []float64{4, 4, 20}) || !slices.Equal(e.CumulativeJ["B"], []float64{0, 9, 9}) ||
		!slices.Equal(e.CumulativeBenioff["A"], []float64{2, 2, 6}) || !slices.Equal(e.CumulativeBenioff["B"], []float64{0, 3, 3}) {
		t.Fatalf("%+v", e)
	}
	d := energySeries(evs, 2)
	if len(d.Times) != 2 || !d.Times[1].Equal(t0.Add(3*time.Second)) || !slices.Equal(d.CumulativeJ["A"], []float64{4, 20}) {
		t.Fatalf("thinned: %+v", d)
	}
}

func TestPreferredMagnitude(t *testing.T) {
	m := Measurements{Magnitudes: []MagnitudeEntry{{Type: "Md", Value: 1.2, Method: "md"}, {Type: "ML", Value: 1.5, Method: "ml"}}}
	m.prefer([]string{"ML", "Md"})
	if m.Magnitude == nil || *m.Magnitude != 1.5 || m.MagnitudeType != "ML" || m.MagnitudeMethod != "ml" {
		t.Fatalf("%+v", m)
	}
	only := Measurements{Magnitudes: []MagnitudeEntry{{Type: "Md", Value: 1.2}}}
	only.prefer([]string{"ML", "Md"})
	if only.MagnitudeType != "Md" {
		t.Fatalf("%+v", only)
	}
	v := 2.0
	kept := Measurements{Magnitude: &v, MagnitudeType: "ML", Magnitudes: []MagnitudeEntry{{Type: "Md", Value: 1.2}}}
	kept.prefer([]string{"Md"})
	if *kept.Magnitude != 2 || kept.MagnitudeType != "ML" {
		t.Fatalf("an explicit magnitude is kept: %+v", kept)
	}
}

func TestClassificationCheck(t *testing.T) {
	types := map[string]bool{"VTA": true, "LF": true}
	ok := ClassificationInput{SuggestedType: "VTA", Confidence: 0.8, Probabilities: map[string]float64{"VTA": 0.8, "LF": 0.2},
		SignalClass: "vt", Features: map[string]float64{"peak_hz": 7.5}, Method: "rules"}
	if err := ok.check(types); err != nil {
		t.Fatal(err)
	}
	bad := func(f func(c *ClassificationInput)) ClassificationInput {
		c := ok
		c.Probabilities, c.Features = map[string]float64{"VTA": 0.8}, map[string]float64{"peak_hz": 7.5}
		f(&c)
		return c
	}
	many := map[string]float64{}
	for i := range 41 {
		many[string(rune('a'+i%26))+string(rune('a'+i/26))] = 1
	}
	for name, c := range map[string]ClassificationInput{
		"unknown type":   bad(func(c *ClassificationInput) { c.SuggestedType = "XX" }),
		"confidence":     bad(func(c *ClassificationInput) { c.Confidence = 1.2 }),
		"nan confidence": bad(func(c *ClassificationInput) { c.Confidence = math.NaN() }),
		"probability":    bad(func(c *ClassificationInput) { c.Probabilities["LF"] = -0.1 }),
		"method":         bad(func(c *ClassificationInput) { c.Method = "magic" }),
		"signal class":   bad(func(c *ClassificationInput) { c.SignalClass = "VT" }),
		"model class":    bad(func(c *ClassificationInput) { c.Method = "model" }),
		"feature name":   bad(func(c *ClassificationInput) { c.Features["Peak Hz"] = 1 }),
		"feature value":  bad(func(c *ClassificationInput) { c.Features["x"] = math.Inf(1) }),
		"many features":  bad(func(c *ClassificationInput) { c.Features = many }),
	} {
		if err := c.check(types); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}
