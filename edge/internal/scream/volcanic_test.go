package scream

import (
	"math"
	"testing"
	"time"
)

func TestVolcanicSignal(t *testing.T) {
	// Deterministic, and continuous across block boundaries.
	t0 := time.Date(2026, 11, 28, 0, 0, 0, 0, time.UTC)
	a := VolcanicBlock("ST01Z2", t0, 0, 200, 100)
	b := VolcanicBlock("ST01Z2", t0, 100, 100, 100)
	for i := range b {
		if a[100+i] != b[i] {
			t.Fatalf("sample %d differs between blocks", 100+i)
		}
	}

	// Over a day: about half the slots hold an event, every kind occurs.
	kinds := map[int]int{}
	n := 0
	day := int64(86400 / VolcanicSlotSeconds)
	start := t0.Unix() / VolcanicSlotSeconds
	for s := start; s < start+day; s++ {
		if e, ok := VolcanicSlot(s); ok {
			n++
			kinds[e.Kind]++
			if e.Onset < float64(s*VolcanicSlotSeconds) || e.Onset >= float64(s*VolcanicSlotSeconds+30) {
				t.Fatalf("onset outside the slot's first 30 s: %+v", e)
			}
		}
	}
	if n < int(day)*4/10 || n > int(day)*6/10 || len(kinds) != 5 {
		t.Fatalf("%d events in %d slots, kinds %v", n, day, kinds)
	}

	// An event stands well above the noise, and arrives later at a more distant station.
	var ev VolcanicEvent
	for s := start; ; s++ {
		if e, ok := VolcanicSlot(s); ok && e.Kind == VolcanicVT && e.Size > 8000 {
			ev = e
			break
		}
	}
	peak := func(station string, from, to float64) (float64, float64) {
		best, at := 0.0, 0.0
		for x := from; x < to; x += 0.01 {
			v := math.Abs(float64(VolcanicSample(station, 'Z', x)) - 2000)
			if v > best {
				best, at = v, x
			}
		}
		return best, at
	}
	noise, _ := peak("ST01", ev.Onset-20, ev.Onset-12)
	sig, _ := peak("ST01", ev.Onset, ev.Onset+10)
	if sig < 4*noise {
		t.Fatalf("event peak %g against noise %g", sig, noise)
	}
	d1, _ := stationProps("ST01")
	d2, _ := stationProps("ST02")
	if d1 == d2 {
		t.Fatal("stations should differ in delay")
	}
}

func TestVolcanicGeometry(t *testing.T) {
	g := &Geometry{Summit: GeoPoint{Lat: -7.5407, Lon: 100.4457, ElevM: 2930}, VpKmS: 2.5, VpVs: 1.73,
		Stations: map[string]GeoPoint{"NEAR": {Lat: -7.5420, Lon: 100.4450, ElevM: 2700}, "FAR": {Lat: -7.60, Lon: 100.40, ElevM: 1000}}}
	SetVolcanicGeometry(g)
	defer SetVolcanicGeometry(nil)
	var e VolcanicEvent
	for s := int64(0); ; s++ {
		if ev, ok := VolcanicSlot(s); ok && ev.Kind == VolcanicVT {
			e = ev
			break
		}
	}
	if e.Up >= -0.8 || e.Up < -6 || math.Hypot(e.East, e.North) > 2 {
		t.Fatalf("a VT source within 2 km of the summit, 0.8 to 6 km below it: %+v", e)
	}
	pn, sn, gn := arrival(e, "NEAR")
	pf, sf, gf := arrival(e, "FAR")
	if !(pn < pf && gn > gf) {
		t.Fatalf("the nearer station hears it first and louder: near %g %g, far %g %g", pn, gn, pf, gf)
	}
	x, y, z := g.ENU(g.Stations["FAR"])
	d := math.Sqrt((x-e.East)*(x-e.East) + (y-e.North)*(y-e.North) + (z-e.Up)*(z-e.Up))
	if math.Abs(pf-d/2.5) > 1e-9 || math.Abs((sf-pf)-d*(1.73-1)/2.5) > 1e-9 || sn <= pn {
		t.Fatalf("travel times: P %g S %g for %g km", pf, sf, d)
	}
	src := g.Source(e)
	if sx, sy, sz := g.ENU(src); math.Abs(sx-e.East) > 1e-9 || math.Abs(sy-e.North) > 1e-9 || math.Abs(sz-e.Up) > 1e-9 {
		t.Fatal("Source and ENU must be inverses")
	}
}

func TestVolcanicRepeaters(t *testing.T) {
	SetVolcanicRepeaters(3)
	defer SetVolcanicRepeaters(0)
	start := time.Date(2026, 11, 28, 0, 0, 0, 0, time.UTC).Unix() / VolcanicSlotSeconds
	byFamily := map[int][]VolcanicEvent{}
	n := 0
	for s := start; s < start+960; s++ {
		if e, ok := VolcanicSlot(s); ok {
			n++
			if e.Family > 0 {
				byFamily[e.Family] = append(byFamily[e.Family], e)
			}
		}
	}
	reps := len(byFamily[1]) + len(byFamily[2]) + len(byFamily[3])
	if len(byFamily) != 3 || reps < n*4/10 || reps > n*6/10 {
		t.Fatalf("%d repeaters of %d events in families %d", reps, n, len(byFamily))
	}
	// Members of a family share source and waveform, scaled by their size; other events do not.
	shape := func(e VolcanicEvent) []float64 {
		d, _, _ := arrival(e, "ST02")
		out := make([]float64, 600)
		for i := range out {
			out[i] = eventValue(e, "ST02", 'Z', e.Onset+d+float64(i)/100, 0) / e.Size
		}
		return out
	}
	cc := func(a, b []float64) float64 {
		var ab, aa, bb float64
		for i := range a {
			ab, aa, bb = ab+a[i]*b[i], aa+a[i]*a[i], bb+b[i]*b[i]
		}
		return ab / math.Sqrt(aa*bb)
	}
	f := byFamily[1]
	if f[0].East != f[1].East || f[0].Up != f[1].Up || f[0].Kind != f[1].Kind {
		t.Fatalf("family members differ in source: %+v %+v", f[0], f[1])
	}
	if c := cc(shape(f[0]), shape(f[1])); c < 0.999 {
		t.Fatalf("family members correlate at %.3f", c)
	}
	if c := cc(shape(byFamily[1][0]), shape(byFamily[2][0])); c > 0.5 {
		t.Fatalf("different families correlate at %.3f", c)
	}
}
