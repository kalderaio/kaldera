package ppsd

import (
	"encoding/json"
	"math"
	"os"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/inventory"
	"github.com/openkaldera/kaldera/shared/mseed3"
)

// The same synthetic channel through ObsPy's PPSD (testdata/ppsd_ref.py): the median PSD agrees within 1 dB.
func TestMatchesObsPy(t *testing.T) {
	b, err := os.ReadFile("testdata/ppsd-obspy.json")
	if err != nil {
		t.Fatal(err)
	}
	var ref struct {
		Rate     float64      `json:"rate"`
		Seconds  int          `json:"seconds"`
		Seed     uint32       `json:"seed"`
		Sensor   float64      `json:"sensor"`
		Logger   float64      `json:"logger"`
		Norm     float64      `json:"normalization_factor"`
		Poles    [][2]float64 `json:"poles"`
		Segments []string     `json:"segments"`
		Periods  []float64    `json:"periods"`
		Median   []float64    `json:"median_db"`
	}
	if err := json.Unmarshal(b, &ref); err != nil {
		t.Fatal(err)
	}
	tr := NewTracker(Config{})
	tr.SetInventory(testInventory(inventory.Stream{SampleRate: ref.Rate, Response: &inventory.Response{InputUnits: "M/S", Stages: []inventory.Stage{
		{Kind: inventory.StagePAZ, InputUnits: "M/S", OutputUnits: "V", Gain: ref.Sensor, GainFrequency: 5, Transfer: "LAPLACE (RADIANS/SECOND)",
			NormalizationFactor: ref.Norm, NormalizationFrequency: 5, Zeros: [][2]float64{{0, 0}, {0, 0}}, Poles: ref.Poles},
		{Kind: inventory.StageGain, InputUnits: "V", OutputUnits: "COUNTS", Gain: ref.Logger},
	}}}))
	state := ref.Seed
	start := time.Date(2026, 3, 1, 0, 0, 0, 0, time.UTC)
	per := int(10 * ref.Rate)
	for i := 0; i < ref.Seconds/10; i++ {
		s := make([]int32, per)
		for j := range s {
			state = 1664525*state + 1013904223
			s[j] = int32(state>>20) - 2048
		}
		tr.Add(&mseed3.Record{SID: testSID, Start: start.Add(time.Duration(i) * 10 * time.Second), SampleRate: ref.Rate, Samples: s})
	}
	segs := tr.Take()
	if len(segs) != len(ref.Segments) {
		t.Fatalf("%d segments, ObsPy has %d", len(segs), len(ref.Segments))
	}
	med := Summarize(segs, nil).Median
	compared, worst := 0, 0.0
	for j, v := range med {
		p := Period(KMin + j)
		if math.IsNaN(v) || p < ref.Periods[0] || p > ref.Periods[len(ref.Periods)-1] {
			continue
		}
		// ObsPy's period bins sit at other centres: interpolate in log period.
		k := 1
		for k < len(ref.Periods)-1 && ref.Periods[k] < p {
			k++
		}
		x := math.Log(p/ref.Periods[k-1]) / math.Log(ref.Periods[k]/ref.Periods[k-1])
		want := ref.Median[k-1] + x*(ref.Median[k]-ref.Median[k-1])
		d := math.Abs(v - want)
		worst = math.Max(worst, d)
		if d > 1 {
			t.Errorf("%.3g s: %.2f dB, ObsPy %.2f", p, v, want)
		}
		compared++
	}
	if compared < 50 {
		t.Fatalf("only %d periods compared", compared)
	}
	t.Logf("%d periods from %.3g s, largest difference %.2f dB", compared, ref.Periods[0], worst)
}
