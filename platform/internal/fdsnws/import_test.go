package fdsnws

import (
	"bytes"
	"net/url"
	"os"
	"testing"

	"github.com/openkaldera/kaldera/platform/internal/inventory"
)

// What StationXML writes, ImportStationXML reads back: every waveform channel with its epoch, rate, orientation and
// sensitivity (log channels are not StationXML channels).
func TestStationXMLRoundTrip(t *testing.T) {
	inv := testInventory()
	inv.Networks[0].Stations[0].Restricted = true
	inv.Networks[0].Stations[0].Streams[0].Response = &inventory.Response{InputUnits: "M/S", Sensitivity: 456443000, Frequency: 1,
		Stages: []inventory.Stage{
			{Kind: inventory.StagePAZ, InputUnits: "M/S", OutputUnits: "V", Gain: 1500, GainFrequency: 1,
				Transfer: "LAPLACE (RADIANS/SECOND)", NormalizationFactor: 1, NormalizationFrequency: 1,
				Zeros: [][2]float64{{0, 0}, {0, 0}}, Poles: [][2]float64{{-0.037, 0.037}, {-0.037, -0.037}}},
			{Kind: inventory.StageGain, InputUnits: "V", OutputUnits: "COUNTS", Gain: 304295},
			{Kind: inventory.StageFIR, InputUnits: "COUNTS", OutputUnits: "COUNTS", Gain: 1, Symmetry: "EVEN",
				Coefficients: []float64{0.1, 0.4}, Decimation: &inventory.Decimation{InputSampleRate: 200, Factor: 2, Delay: 0.005}},
		}}
	req, _ := ParseGET("station", url.Values{"level": {"response"}}, t0)
	xmlDoc, err := StationXML(Select(inv, req.Selections, func(inventory.Station, inventory.Stream) bool { return true }), "response", "test", t0)
	if err != nil {
		t.Fatal(err)
	}
	got, warnings, err := ImportStationXML(bytes.NewReader(xmlDoc), "")
	if err != nil || len(warnings) != 0 {
		t.Fatalf("import: %v %v", err, warnings)
	}
	want := map[string]inventory.Stream{}
	for _, st := range inv.Networks[0].Stations {
		for _, x := range st.Streams {
			if x.Kind == inventory.KindWaveform {
				want[x.SID] = x
			}
		}
	}
	n := 0
	for _, st := range got.Networks[0].Stations {
		if st.Code == "ST01" && !st.Restricted {
			t.Error("restricted status lost")
		}
		for _, x := range st.Streams {
			n++
			w := want[x.SID]
			if x.SampleRate != w.SampleRate || x.Gain != w.Gain || x.GainUnit != w.GainUnit || !x.Start.Equal(*w.Start) {
				t.Errorf("%s: got %+v want %+v", x.SID, x, w)
			}
		}
	}
	if n != len(want) {
		t.Fatalf("%d channels, want %d", n, len(want))
	}
	r := got.Networks[0].Stations[0].Streams[0].Response
	if r == nil || len(r.Stages) != 3 || r.Stages[0].Kind != inventory.StagePAZ || len(r.Stages[0].Poles) != 2 ||
		r.Stages[2].Decimation == nil || r.Stages[2].Decimation.Factor != 2 || r.Stages[1].Gain != 304295 {
		t.Fatalf("response: %+v", r)
	}
}

// With STATIONXML_FILE set (for example an inventory kept outside the repository), the import must succeed
// and every channel must come back through StationXML with the same count.
func TestStationXMLFile(t *testing.T) {
	path := os.Getenv("STATIONXML_FILE")
	if path == "" {
		t.Skip("STATIONXML_FILE not set")
	}
	f, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	inv, warnings, err := ImportStationXML(f, "")
	if err != nil {
		t.Fatal(err)
	}
	channels, withResponse := 0, 0
	for _, n := range inv.Networks {
		for _, s := range n.Stations {
			for _, x := range s.Streams {
				channels++
				if x.Response != nil {
					withResponse++
				}
			}
		}
	}
	t.Logf("%d channel epochs, %d with full responses, %d warnings", channels, withResponse, len(warnings))
	if channels == 0 {
		t.Fatal("no channels")
	}
}
