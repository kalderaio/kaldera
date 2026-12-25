package twin

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

type thermalVolcano struct {
	*fakeVolcano
	overview *ThermalOverview
	series   map[string]*ThermalSeries
	vrp      *ThermalVRP
}

func (f *thermalVolcano) ThermalOverview(context.Context, string) (*ThermalOverview, error) {
	return f.overview, f.err("thermal")
}
func (f *thermalVolcano) ThermalSeries(_ context.Context, sid string, _, _ time.Time) (*ThermalSeries, error) {
	return f.series[sid], f.err("thermal")
}
func (f *thermalVolcano) ThermalVRP(context.Context, string, time.Time, time.Time) (*ThermalVRP, error) {
	return f.vrp, f.err("thermal")
}

func thermalAt(at time.Time, p95 float64, anomalous bool) ThermalSample {
	return ThermalSample{At: at, MaxC: p95 + 10, MeanC: p95 - 10, P95C: p95, Anomalous: anomalous}
}

func TestVolcanoStateThermal(t *testing.T) {
	fx, v := volcanoFixture(t)
	now := fx.clock
	tv := &thermalVolcano{fakeVolcano: v, series: map[string]*ThermalSeries{}}
	ov := &ThermalOverview{}
	ov.Cameras = make([]struct {
		SID         string `json:"sid"`
		Station     string `json:"station"`
		Label       string `json:"label"`
		Enabled     bool   `json:"enabled"`
		LatestFrame *struct {
			At     time.Time `json:"at"`
			Status string    `json:"status"`
		} `json:"latest_frame"`
		ROIs []struct {
			ID         string         `json:"id"`
			Label      string         `json:"label"`
			Kind       string         `json:"kind"`
			Metric     string         `json:"metric"`
			ThresholdC *float64       `json:"threshold_c"`
			Latest     *ThermalSample `json:"latest"`
		} `json:"rois"`
	}, 1)
	cam := &ov.Cameras[0]
	cam.SID, cam.Station, cam.Label, cam.Enabled = "FDSN:XX_ST01_CM_Y_I_T", "ST01", "Crater, thermal", true
	cam.ROIs = make([]struct {
		ID         string         `json:"id"`
		Label      string         `json:"label"`
		Kind       string         `json:"kind"`
		Metric     string         `json:"metric"`
		ThresholdC *float64       `json:"threshold_c"`
		Latest     *ThermalSample `json:"latest"`
	}, 2)
	last := thermalAt(now.Add(-30*time.Minute), 182, true)
	cam.ROIs[0].ID, cam.ROIs[0].Label, cam.ROIs[0].Metric, cam.ROIs[0].ThresholdC, cam.ROIs[0].Latest = "dome", "Lava dome", "p95", fp(150), &last
	cam.ROIs[1].ID, cam.ROIs[1].Label, cam.ROIs[1].Metric = "frame", "Whole frame", "max"
	ov.Hotspots.RadiusKm, ov.Hotspots.Count24h, ov.Hotspots.Count7d = 5, 3, 7
	ov.Alarms = []ThermalAlarm{{ID: "volcano1.cam.dome.threshold", Kind: "roi_threshold", Level: "warning", Value: 182, Threshold: fp(150), At: last.At, Detail: "Lava dome over threshold"}}
	tv.overview = ov

	sr := &ThermalSeries{}
	sr.Series = make([]struct {
		ROI     string          `json:"roi"`
		Metric  string          `json:"metric"`
		Samples []ThermalSample `json:"samples"`
	}, 2)
	sr.Series[0].ROI, sr.Series[0].Metric = "dome", "p95"
	sr.Series[0].Samples = []ThermalSample{thermalAt(now.Add(-150*time.Minute), 120, false), thermalAt(now.Add(-140*time.Minute), 130, true), thermalAt(now.Add(-30*time.Minute), 182, true)}
	sr.Series[1].ROI, sr.Series[1].Metric = "frame", "max"
	sr.Series[1].Samples = []ThermalSample{thermalAt(now.Add(-150*time.Minute), 60, false)}
	tv.series[cam.SID] = sr

	tv.vrp = &ThermalVRP{}
	tv.vrp.Overpasses = append(tv.vrp.Overpasses, struct {
		At     time.Time `json:"at"`
		Pixels int       `json:"pixels"`
		VRPMW  *float64  `json:"vrp_mw"`
	}{now.Add(-5 * time.Hour), 3, fp(42.5)})
	fx.svc.Volcano = tv

	var st VolcanoState
	from := now.Add(-3 * 24 * time.Hour)
	fx.must(200, "GET", "/v1/volcanoes/volcano1/state?from="+iso(from), adminTok, nil, &st)
	th := st.Thermal
	if th.Status != PartOK || len(th.Cameras) != 1 || len(th.Cameras[0].ROIs) != 2 || len(th.Alarms) != 1 {
		t.Fatalf("thermal: %+v", th)
	}
	dome := th.Cameras[0].ROIs[0]
	if dome.Latest == nil || dome.Latest.ValueC != 182 || !dome.Latest.Anomalous || *dome.ThresholdC != 150 {
		t.Errorf("dome latest: %+v", dome.Latest)
	}
	n := len(st.Times)
	if p := dome.PeakC[n-3]; p == nil || *p != 130 || dome.Anomalies[n-3] != 1 {
		t.Errorf("the hottest of the bin, in the region's metric: %v %v", p, dome.Anomalies[n-3])
	}
	if p := dome.PeakC[n-1]; p == nil || *p != 182 {
		t.Errorf("last bin: %v", p)
	}
	if p := th.Cameras[0].ROIs[1].PeakC[n-3]; p == nil || *p != 70 {
		t.Errorf("the frame reads its max: %v", p)
	}
	if th.Hotspots.Count24h != 3 || th.Hotspots.Pixels[n-5] != 3 || th.Hotspots.VRPMW[n-5] == nil || *th.Hotspots.VRPMW[n-5] != 42.5 {
		t.Errorf("hotspots: %+v", th.Hotspots)
	}

	// Rita may read volcano1 but not the thermal service's data.
	fx.must(200, "GET", "/v1/volcanoes/volcano1/state?from="+iso(from), restrictedTok, nil, &st)
	if st.Thermal.Status != PartForbidden || len(st.Thermal.Cameras) != 0 {
		t.Errorf("rita: %s", st.Thermal.Status)
	}

	v.down["thermal"] = true
	fx.svc.volcanoes = sourceCache{}
	fx.must(200, "GET", "/v1/volcanoes/volcano1/state?from="+iso(from), adminTok, nil, &st)
	if st.Thermal.Status != PartUnavailable {
		t.Errorf("down: %s", st.Thermal.Status)
	}
}

func TestHTTPThermalSources(t *testing.T) {
	var seen []string
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seen = append(seen, r.URL.EscapedPath()+"?"+r.URL.RawQuery)
		if r.Header.Get("Authorization") != "Bearer tok" {
			w.WriteHeader(401)
			return
		}
		switch r.URL.Path {
		case "/v1/overview":
			if r.URL.Query().Get("volcano") == "nowhere" {
				w.WriteHeader(404)
				return
			}
			_, _ = w.Write([]byte(`{"volcano_id":"volcano1","cameras":[{"sid":"FDSN:XX_ST01_CM_Y_I_T","station":"ST01","label":"Crater","enabled":true,"latest_frame":null,"rois":[{"id":"dome","metric":"p95","threshold_c":150,"latest":null}]}],"hotspots":{"radius_km":5,"count_24h":1,"count_7d":2,"last_at":null,"peak_vrp_24h_mw":null},"alarms":[]}`))
		case "/v1/cameras/FDSN:XX_ST01_CM_Y_I_T/series":
			_, _ = w.Write([]byte(`{"series":[{"roi":"dome","metric":"p95","samples":[{"at":"2026-12-01T00:00:00Z","max_c":1,"mean_c":1,"p95_c":1,"anomalous":false}]}]}`))
		case "/v1/hotspots/vrp":
			_, _ = w.Write([]byte(`{"overpasses":[{"at":"2026-12-01T00:00:00Z","pixels":2,"vrp_mw":3.5}]}`))
		default:
			w.WriteHeader(404)
		}
	}))
	defer ts.Close()
	h := &HTTPSources{Thermal: ts.URL, Token: "tok"}
	ctx := context.Background()
	from, to := time.Date(2026, 11, 30, 0, 0, 0, 0, time.UTC), time.Date(2026, 12, 2, 0, 0, 0, 0, time.UTC)
	ov, err := h.ThermalOverview(ctx, "volcano1")
	if err != nil || len(ov.Cameras) != 1 || *ov.Cameras[0].ROIs[0].ThresholdC != 150 {
		t.Fatalf("overview: %v %+v", err, ov)
	}
	if _, err := h.ThermalOverview(ctx, "nowhere"); !errors.Is(err, ErrNoSource) {
		t.Errorf("unknown volcano: %v", err)
	}
	sr, err := h.ThermalSeries(ctx, "FDSN:XX_ST01_CM_Y_I_T", from, to)
	if err != nil || len(sr.Series) != 1 || len(sr.Series[0].Samples) != 1 {
		t.Errorf("series: %v %+v", err, sr)
	}
	vrp, err := h.ThermalVRP(ctx, "volcano1", from, to)
	if err != nil || len(vrp.Overpasses) != 1 || *vrp.Overpasses[0].VRPMW != 3.5 {
		t.Errorf("vrp: %v %+v", err, vrp)
	}
	if seen[2] != "/v1/cameras/FDSN:XX_ST01_CM_Y_I_T/series?from=2026-11-30T00%3A00%3A00Z&to=2026-12-02T00%3A00%3A00Z" {
		t.Errorf("series request: %s", seen[2])
	}
	if _, err := (&HTTPSources{}).ThermalOverview(ctx, "volcano1"); !errors.Is(err, ErrNoSource) {
		t.Errorf("no URL: %v", err)
	}
}
