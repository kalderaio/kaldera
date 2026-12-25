package ppsd

import (
	"encoding/json"
	"math"
	"math/rand/v2"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/inventory"
	"github.com/openkaldera/kaldera/shared/mseed3"
)

func TestModelsArePeterson(t *testing.T) {
	// Table values at their own periods, and the joins that make the published curves continuous.
	for _, c := range []struct {
		p, lo, hi float64
	}{
		{0.1, -162.36 + 5.64*-1, -108.73 + -17.23*-1},
		{1, -166.40, -116.85},
		{6, -97.26 + -66.49*math.Log10(6), -74.66 + -32.95*math.Log10(6)},
		{100, -216.47 + 15.70*2, -151.52 + 10.01*2},
		{1000, -258.28 + 26.60*3, -206.66 + 31.63*3},
	} {
		if got := NLNM(c.p); math.Abs(got-c.lo) > 1e-9 {
			t.Errorf("NLNM(%v) = %v, want %v", c.p, got, c.lo)
		}
		if got := NHNM(c.p); math.Abs(got-c.hi) > 1e-9 {
			t.Errorf("NHNM(%v) = %v, want %v", c.p, got, c.hi)
		}
	}
	for i := 1; i < len(nlnmP)-1; i++ {
		p := nlnmP[i]
		left := nlnmA[i-1] + nlnmB[i-1]*math.Log10(p)
		if math.Abs(left-NLNM(p)) > 0.06 {
			t.Errorf("NLNM jumps at %v s: %v to %v", p, left, NLNM(p))
		}
	}
	for i := 1; i < len(nhnmP)-1; i++ {
		p := nhnmP[i]
		left := nhnmA[i-1] + nhnmB[i-1]*math.Log10(p)
		if math.Abs(left-NHNM(p)) > 0.06 {
			t.Errorf("NHNM jumps at %v s: %v to %v", p, left, NHNM(p))
		}
	}
	if !math.IsNaN(NLNM(0.05)) || !math.IsNaN(NHNM(2e5)) {
		t.Error("models outside their table should be NaN")
	}
	for p := 0.1; p < 1e5; p *= 1.1 {
		if NLNM(p) >= NHNM(p) {
			t.Fatalf("NLNM not below NHNM at %v s", p)
		}
	}
}

func TestFFTMatchesDFT(t *testing.T) {
	n := 64
	re, im := make([]float64, n), make([]float64, n)
	x := make([]float64, n)
	r := rand.New(rand.NewPCG(1, 2))
	for i := range x {
		x[i] = r.NormFloat64()
		re[i] = x[i]
	}
	fft(re, im)
	for k := 0; k < n; k++ {
		var wr, wi float64
		for i, v := range x {
			a := -2 * math.Pi * float64(k*i) / float64(n)
			wr += v * math.Cos(a)
			wi += v * math.Sin(a)
		}
		if math.Abs(wr-re[k]) > 1e-9 || math.Abs(wi-im[k]) > 1e-9 {
			t.Fatalf("bin %d: %v%+vi, want %v%+vi", k, re[k], im[k], wr, wi)
		}
	}
}

const testSID = "FDSN:XX_ST01_00_H_H_Z"

func testInventory(st inventory.Stream) *inventory.Inventory {
	st.SID, st.Kind, st.Channel = testSID, inventory.KindWaveform, "HHZ"
	st.Location = "00"
	return &inventory.Inventory{Networks: []inventory.Network{{Code: "XX", Stations: []inventory.Station{{Code: "ST01", Streams: []inventory.Stream{st}}}}}}
}

// feed sends white noise of standard deviation sigma counts in 10 s records from start for dur.
func feed(tr *Tracker, rate, sigma float64, start time.Time, dur time.Duration, seed uint64) {
	r := rand.New(rand.NewPCG(seed, 7))
	per := int(10 * rate)
	for at := start; at.Before(start.Add(dur)); at = at.Add(10 * time.Second) {
		s := make([]int32, per)
		for i := range s {
			s[i] = int32(math.Round(r.NormFloat64() * sigma))
		}
		tr.Add(&mseed3.Record{SID: testSID, Start: at, SampleRate: rate, Samples: s})
	}
}

func flatLevel(t *testing.T, seg Segment, want float64) {
	t.Helper()
	n := 0
	for i, v := range seg.Curve.DB {
		if math.IsNaN(v) {
			t.Fatalf("period %v s has no value", Period(seg.Curve.K0+i))
		}
		// Averaging dB rather than power reads a little low (about half a dB for the windows of one hour); long periods
		// average few frequency bins, so their estimate scatters more.
		tol := 1.0
		if Period(seg.Curve.K0+i) > 10 {
			tol = 2.5
		}
		if math.Abs(v-want) > tol {
			t.Errorf("period %.3g s: %.2f dB, want %.2f", Period(seg.Curve.K0+i), v, want)
		}
		n++
	}
	if n < 40 {
		t.Fatalf("only %d periods", n)
	}
}

// White noise of variance σ² counts² from an accelerometer of sensitivity S counts per m/s² has the one-sided PSD
// 2σ²/(rate·S²) (m/s²)²/Hz at every frequency.
// ObsPy's PPSD reads the same channel the same way (TestMatchesObsPy).
func TestWhiteNoiseIsFlat(t *testing.T) {
	const rate, sigma, gain = 20.0, 1000.0, 4e5
	want := 10 * math.Log10(2*sigma*sigma/(rate*gain*gain))
	for name, st := range map[string]inventory.Stream{
		"sensitivity": {SampleRate: rate, Gain: gain, GainUnit: "M/S**2"},
		"full": {SampleRate: rate, Response: &inventory.Response{InputUnits: "M/S**2", Sensitivity: gain, Frequency: 1, Stages: []inventory.Stage{
			{Kind: inventory.StagePAZ, InputUnits: "M/S**2", OutputUnits: "V", Gain: 2, Transfer: "LAPLACE (RADIANS/SECOND)", NormalizationFactor: 1},
			{Kind: inventory.StageGain, InputUnits: "V", OutputUnits: "COUNTS", Gain: gain / 2},
		}}},
	} {
		t.Run(name, func(t *testing.T) {
			tr := NewTracker(Config{})
			tr.SetInventory(testInventory(st))
			start := time.Date(2026, 3, 1, 10, 0, 0, 0, time.UTC)
			feed(tr, rate, sigma, start, 95*time.Minute, 3)
			segs := tr.Take()
			if len(segs) != 2 {
				t.Fatalf("%d segments, want 10:00 and 10:30", len(segs))
			}
			if !segs[0].Start.Equal(start) || !segs[1].Start.Equal(start.Add(Half)) || segs[0].Response != name {
				t.Fatalf("segments %v %v %s", segs[0].Start, segs[1].Start, segs[0].Response)
			}
			if segs[0].Windows != 2*((int(rate*1800)-16384)/4096+1) {
				t.Fatalf("%d windows", segs[0].Windows)
			}
			flatLevel(t, segs[0], want)
			// Shortest period: the octave's top at Nyquist; longest: its bottom above three frequency steps.
			if p := Period(segs[0].Curve.K0); p < 2*math.Sqrt2/rate || p > 2*math.Sqrt2/rate*math.Pow(2, 1.0/8) {
				t.Errorf("shortest period %v s", p)
			}
		})
	}
}

func TestVelocityIsDifferentiated(t *testing.T) {
	c, kind := correctorFor(inventory.Stream{Channel: "HHZ", Gain: 1e9, GainUnit: "NM/S"})
	if kind != ResponseSensitivity {
		t.Fatal(kind)
	}
	// 1e9 counts per nm/s: a count² is 1e-18 (nm/s)², 1e-36 (m/s)²; acceleration multiplies power by (2πf)².
	f := 2.0
	want := 1e-18 * 1e-18 * math.Pow(2*math.Pi*f, 2)
	if got := c.factor(f); math.Abs(got-want)/want > 1e-12 {
		t.Fatalf("factor %g, want %g", got, want)
	}
}

func TestResponseShape(t *testing.T) {
	// A 1 Hz geophone (two zeros at 0, poles at ω0·(-0.707 ± 0.707i)) normalised to 1 at 10 Hz: flat above, f² below.
	w0 := 2 * math.Pi
	paz := inventory.Stage{Kind: inventory.StagePAZ, Gain: 30, GainFrequency: 10, Transfer: "LAPLACE (RADIANS/SECOND)",
		Zeros: [][2]float64{{0, 0}, {0, 0}}, Poles: [][2]float64{{-0.7071 * w0, 0.7071 * w0}, {-0.7071 * w0, -0.7071 * w0}}}
	h10 := pazAt(&paz, 10)
	paz.NormalizationFactor = 1 / math.Hypot(real(h10), imag(h10))
	c := &corrector{exp: 0, scale: 1, gain: 30, shape: []inventory.Stage{paz}}
	if got := math.Sqrt(1 / c.factor(10)); math.Abs(got-30) > 1e-9 {
		t.Fatalf("|H(10 Hz)| = %v", got)
	}
	ratio := math.Sqrt(c.factor(0.1) / c.factor(0.01))
	if math.Abs(ratio-0.01) > 0.001 {
		t.Fatalf("below the corner the amplitude should fall as f²: ratio %v", ratio)
	}
	// An even-symmetric FIR is normalised at its gain frequency.
	fir := inventory.Stage{Kind: inventory.StageFIR, Symmetry: "EVEN", Coefficients: []float64{0.25, 0.25}, GainFrequency: 0, Decimation: &inventory.Decimation{InputSampleRate: 100, Factor: 1}}
	if v := stageAt(&fir, 0); math.Abs(real(v)-1) > 1e-12 {
		t.Fatalf("FIR at 0 Hz %v", v)
	}
}

func TestChannelsWithoutResponse(t *testing.T) {
	for _, c := range []struct {
		st   inventory.Stream
		want string
	}{
		{inventory.Stream{Channel: "HHZ"}, ResponseNone},
		{inventory.Stream{Channel: "ENZ"}, ResponseNone},
		{inventory.Stream{Channel: "BDF", Gain: 100, GainUnit: "PA"}, ""},
		{inventory.Stream{Channel: "UXZ"}, ""},
	} {
		if corr, kind := correctorFor(c.st); kind != c.want || (kind == ResponseNone && corr != nil) {
			t.Errorf("%s: %q", c.st.Channel, kind)
		}
	}
	tr := NewTracker(Config{})
	tr.SetInventory(testInventory(inventory.Stream{SampleRate: 20}))
	feed(tr, 20, 100, time.Date(2026, 3, 1, 10, 0, 0, 0, time.UTC), 95*time.Minute, 1)
	if segs := tr.Take(); len(segs) != 0 {
		t.Fatalf("a channel without a response got %d segments", len(segs))
	}
	st := tr.States()
	if len(st) != 1 || st[0].Response != ResponseNone {
		t.Fatalf("%+v", st)
	}
}

func TestGapsAndDuplicates(t *testing.T) {
	tr := NewTracker(Config{})
	tr.SetInventory(testInventory(inventory.Stream{SampleRate: 20, Gain: 1e5, GainUnit: "M/S**2"}))
	start := time.Date(2026, 3, 1, 10, 0, 0, 0, time.UTC)
	feed(tr, 20, 100, start, 20*time.Minute, 1)
	feed(tr, 20, 100, start.Add(10*time.Minute), 5*time.Minute, 2) // the other gateway's copies: dropped
	feed(tr, 20, 100, start.Add(40*time.Minute), 55*time.Minute, 3)
	if _, n, _, ok := tr.Live(testSID); !ok || n == 0 {
		t.Fatal("no live PSD")
	}
	segs := tr.Take()
	// 10:00 lost 20 minutes of its first half: below the coverage it needs. 10:30 started at 10:40.
	if len(segs) != 0 {
		t.Fatalf("segments with too few windows were kept: %v", segs[0].Windows)
	}
	tr.SetConfig(Config{MinCoverage: 0.3})
	feed(tr, 20, 100, start.Add(95*time.Minute), 60*time.Minute, 4)
	segs = tr.Take()
	if len(segs) != 2 || !segs[0].Start.Equal(start.Add(time.Hour)) {
		t.Fatalf("%d segments", len(segs))
	}
}

func TestTickClosesStoppedChannels(t *testing.T) {
	tr := NewTracker(Config{})
	tr.SetInventory(testInventory(inventory.Stream{SampleRate: 20, Gain: 1e5, GainUnit: "M/S**2"}))
	start := time.Date(2026, 3, 1, 10, 0, 0, 0, time.UTC)
	feed(tr, 20, 100, start, 60*time.Minute, 1)
	if len(tr.Take()) != 0 {
		t.Fatal("the hour is not closed before its last half hour ends")
	}
	tr.Tick(start.Add(62 * time.Minute))
	if len(tr.Take()) != 0 {
		t.Fatal("closed before it was late")
	}
	tr.Tick(start.Add(66 * time.Minute))
	if segs := tr.Take(); len(segs) != 1 {
		t.Fatalf("%d segments after the channel stopped", len(segs))
	}
}

func seg(start time.Time, db func(p float64) float64) Segment {
	c := Curve{K0: -20}
	for k := -20; k <= 50; k++ {
		c.DB = append(c.DB, db(Period(k)))
	}
	return Segment{SID: testSID, Start: start, Curve: c, Response: ResponseFull}
}

func TestSummaryHistogramAndFlags(t *testing.T) {
	start := time.Date(2026, 3, 1, 0, 0, 0, 0, time.UTC)
	var segs []Segment
	for i := 0; i < 48; i++ {
		day := i >= 14 && i < 36 // segments centred 07:30 to 18:00 UTC carry 10 dB more cultural noise
		segs = append(segs, seg(start.Add(time.Duration(i)*Half), func(p float64) float64 {
			v := (NLNM(p) + NHNM(p)) / 2
			if day && p < 1 {
				v += 10
			}
			return v
		}))
	}
	s := Summarize(segs, DefaultBands())
	if s.Segments != 48 || s.NLNMDistanceDB == nil || *s.BelowNLNMPct != 0 || *s.AboveNHNMPct != 0 {
		t.Fatalf("%+v", s)
	}
	j := 0 - KMin // 1 s
	if mid := (NLNM(1) + NHNM(1)) / 2; math.Abs(s.Median[j]-mid) > 0.01 || math.Abs(s.Mode[j]-(math.Floor(mid)+0.5)) > 1e-9 {
		t.Fatalf("median %v mode %v at 1 s", s.Median[j], s.Mode[j])
	}
	if s.Bands[0].Name != "cultural" || s.Bands[0].DB == nil {
		t.Fatalf("%+v", s.Bands)
	}
	h := Histogram(segs)
	var total uint32
	for _, c := range h[j].Counts {
		total += c
	}
	if total != 48 || len(h[0].Counts) != 0 {
		t.Fatalf("histogram at 1 s holds %d", total)
	}
	tod := TimeOfDay(segs)
	k := -8 - KMin // 0.5 s
	if d := tod[24][k] - tod[2][k]; math.Abs(d-10) > 0.01 {
		t.Fatalf("day minus night at 0.5 s: %v", d)
	}
	if bs := BandSeries(segs, DefaultBands()); len(bs) != 48 || bs[20].DB[0] == nil {
		t.Fatal("band series")
	}

	tr := NewTracker(Config{FlagHours: 3})
	var dead []Segment
	for i := 0; i < 8; i++ {
		dead = append(dead, seg(start.Add(time.Duration(i)*Half), func(p float64) float64 { return NLNM(p) - 15 }))
	}
	tr.Seed(dead[:1])
	if st := tr.States(); len(st[0].Flags) != 0 {
		t.Fatal("one segment raises nothing")
	}
	tr.Seed(dead[1:])
	st := tr.States()
	if len(st) != 1 || len(st[0].Flags) != 1 || st[0].Flags[0].Kind != FlagDead || st[0].Flags[0].Severity != "fault" {
		t.Fatalf("%+v", st)
	}
	if !st[0].Flags[0].Since.Equal(start.Add(90 * time.Minute)) {
		t.Fatalf("since %v: the flag rose when the second segment ended", st[0].Flags[0].Since)
	}
	tr.Seed([]Segment{seg(start.Add(4*time.Hour), func(p float64) float64 { return NHNM(p) + 5 })})
	if st = tr.States(); len(st[0].Flags) != 1 || st[0].Flags[0].Kind != FlagDead {
		t.Fatalf("3 h of history still mostly dead: %+v", st[0].Flags)
	}
	for i := 9; i < 16; i++ {
		tr.Seed([]Segment{seg(start.Add(time.Duration(i)*Half), func(p float64) float64 { return NHNM(p) + 5 })})
	}
	if st = tr.States(); len(st[0].Flags) != 1 || st[0].Flags[0].Kind != FlagNoisy || st[0].Flags[0].Severity != "warning" {
		t.Fatalf("%+v", st[0].Flags)
	}
}

func TestEncodings(t *testing.T) {
	db := []float64{-140.04, math.NaN(), -99.96, -400}
	got := decodeDB(encodeDB(db))
	if got[0] != -140 || !math.IsNaN(got[1]) || got[2] != -100 || got[3] != -300 {
		t.Fatalf("%v", got)
	}
	b, _ := json.Marshal(Grid{-140.04, math.NaN()})
	if string(b) != "[-140,null]" {
		t.Fatal(string(b))
	}
	var g Grid
	if err := json.Unmarshal(b, &g); err != nil || g[0] != -140 || !math.IsNaN(g[1]) {
		t.Fatal(g, err)
	}
	segs, err := parseRows([]byte(`{"sid":"` + testSID + `","start":"2026-03-01T10:30:00Z","k0":-20,"db":[-1400,-32768],"response":"full","windows":14}` + "\n"))
	if err != nil || len(segs) != 1 || segs[0].Curve.DB[0] != -140 || !math.IsNaN(segs[0].Curve.DB[1]) || segs[0].Start.Minute() != 30 {
		t.Fatal(segs, err)
	}
}

func TestConfigCheck(t *testing.T) {
	for _, c := range []Config{
		{FlagHours: -1}, {DeadPct: 120}, {MinCoverage: 2},
		{Bands: []Band{{Name: "a", MinPeriodS: 2, MaxPeriodS: 1}}},
		{Bands: []Band{{Name: "a", MinPeriodS: 1, MaxPeriodS: 2}, {Name: "a", MinPeriodS: 3, MaxPeriodS: 4}}},
		{Bands: []Band{{Name: "", MinPeriodS: 1, MaxPeriodS: 2}}},
		{Bands: []Band{{Name: "a", MinPeriodS: 1, MaxPeriodS: 2000}}},
	} {
		if c.Check() == nil {
			t.Errorf("%+v accepted", c)
		}
	}
	var c Config
	c.Defaults()
	if c.Check() != nil || len(c.Bands) != 3 {
		t.Fatal(c)
	}
}

func TestBackfillComputesLikeTheTracker(t *testing.T) {
	inv := testInventory(inventory.Stream{SampleRate: 20, Gain: 1e5, GainUnit: "M/S**2"})
	none := inventory.Stream{SID: "FDSN:XX_ST01_00_E_N_Z", Kind: inventory.KindWaveform, Channel: "ENZ", SampleRate: 20}
	inv.Networks[0].Stations[0].Streams = append(inv.Networks[0].Stations[0].Streams, none)
	start := time.Date(2026, 3, 1, 10, 0, 0, 0, time.UTC)
	if got := Backfillable(inv, start, start.Add(time.Hour)); len(got) != 1 || got[0] != testSID {
		t.Fatalf("backfillable %v", got)
	}

	live := NewTracker(Config{})
	live.SetInventory(inv)
	feed(live, 20, 100, start, 3*time.Hour, 1)
	live.Tick(start.Add(4 * time.Hour))
	want := live.Take()

	var recs []*mseed3.Record
	r := rand.New(rand.NewPCG(1, 7))
	for at := start; at.Before(start.Add(3 * time.Hour)); at = at.Add(10 * time.Second) {
		s := make([]int32, 200)
		for i := range s {
			s[i] = int32(math.Round(r.NormFloat64() * 100))
		}
		recs = append([]*mseed3.Record{{SID: testSID, Start: at, SampleRate: 20, Samples: s}}, recs...) // newest first
	}
	got := Compute(inv, Config{}, recs, start.Add(time.Hour), start.Add(2*time.Hour))
	if len(got) != 2 || !got[0].Start.Equal(start.Add(time.Hour)) || !got[1].Start.Equal(start.Add(90*time.Minute)) {
		t.Fatalf("%d segments: %+v", len(got), got)
	}
	for _, w := range want {
		if w.Start.Equal(got[0].Start) {
			for i := range w.Curve.DB {
				if math.Abs(w.Curve.DB[i]-got[0].Curve.DB[i]) > 1e-9 {
					t.Fatalf("period %d differs: %v vs %v", i, w.Curve.DB[i], got[0].Curve.DB[i])
				}
			}
			return
		}
	}
	t.Fatal("live tracker has no segment at the same start")
}

func TestBandsAreCapped(t *testing.T) {
	var c Config
	for i := 0; i <= MaxBands; i++ {
		c.Bands = append(c.Bands, Band{Name: string(rune('a' + i)), MinPeriodS: 1, MaxPeriodS: 2})
	}
	if c.Check() == nil {
		t.Fatal("too many bands accepted")
	}
}
