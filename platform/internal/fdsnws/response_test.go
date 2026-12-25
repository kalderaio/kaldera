package fdsnws

import (
	"encoding/json"
	"testing"

	"github.com/openkaldera/kaldera/platform/internal/inventory"
)

func TestResponseEndpoint(t *testing.T) {
	inv := testInventory()
	z := &inv.Networks[0].Stations[0].Streams[0]
	z.Response = &inventory.Response{InputUnits: "M/S", Sensitivity: 456443000, Frequency: 1, Stages: []inventory.Stage{
		{Kind: inventory.StagePAZ, InputUnits: "M/S", OutputUnits: "V", Gain: 754.3, GainFrequency: 1, Transfer: "LAPLACE (RADIANS/SECOND)",
			NormalizationFactor: 1, NormalizationFrequency: 1, Zeros: [][2]float64{{0, 0}, {0, 0}}, Poles: [][2]float64{{-0.037, 0.037}, {-0.037, -0.037}}},
		{Kind: inventory.StageGain, InputUnits: "V", OutputUnits: "COUNTS", Gain: 605120, GainFrequency: 1},
	}}
	inv.Networks[0].Stations[1].Restricted = true
	inv.Networks[0].Stations[1].Latitude = -7.54321
	srv, _, _ := newService(t, inv)

	read := func(sid, token string) (int, ChannelResponse) {
		code, body := get(t, srv.URL+"/v1/response?sid="+sid+"&time=2026-11-28T00:00:00Z", token)
		var out ChannelResponse
		if code == 200 {
			if err := json.Unmarshal(body, &out); err != nil {
				t.Fatalf("%s", body)
			}
		}
		return code, out
	}

	code, r := read("FDSN:XX_ST01_00_H_H_Z", "reader-all-000")
	if code != 200 || r.Response == nil || len(r.Response.Stages) != 2 || r.Sensitivity != nil || r.Station != "ST01" || r.SampleRate != 100 {
		t.Fatalf("stages: %d %+v", code, r)
	}
	code, r = read("FDSN:XX_ST01_00_H_H_N", "reader-all-000")
	if code != 200 || r.Response != nil || r.Sensitivity == nil || r.Sensitivity.InputUnits != "M/S" || r.Sensitivity.Value != 456443000 {
		t.Fatalf("sensitivity only: %d %+v", code, r)
	}
	if code, r = read("FDSN:XX_ST02_00_H_H_Z", "reader-all-000"); code != 200 || r.Latitude != -7.5 {
		t.Fatalf("a restricted station's position is rounded: %d %+v", code, r)
	}
	if code, _ = read("FDSN:XX_ST01_00_H_H_Z", "reader-st02-000"); code != 204 {
		t.Fatalf("unreadable station: %d", code)
	}
	if code, _ = read("FDSN:XX_ST01__L_O_G", "reader-all-000"); code != 204 {
		t.Fatalf("log stream: %d", code)
	}
	if code, _ = get(t, srv.URL+"/v1/response?sid=bogus", "reader-all-000"); code != 400 {
		t.Fatalf("bad sid: %d", code)
	}
	if code, _ = get(t, srv.URL+"/v1/response?sid=FDSN:XX_ST01_00_H_H_Z", ""); code != 401 {
		t.Fatalf("anonymous: %d", code)
	}
}
