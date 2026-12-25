package twin

import (
	"context"
	"math"
	"os"
	"slices"
	"testing"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
	"github.com/openkaldera/kaldera/platform/internal/authz"
)

type fakeVolcano struct {
	now       time.Time
	down      map[string]bool
	hypos     []Hypocentre
	models    []SourceModel
	levels    *ActivityLevels
	velocity  []Velocity
	seriesFor map[string][]SeriesPoint
}

func (f *fakeVolcano) err(name string) error {
	if f.down[name] {
		return context.DeadlineExceeded
	}
	return nil
}

func (f *fakeVolcano) Hypocentres(_ context.Context, _, _ string, from, to time.Time) ([]Hypocentre, error) {
	var out []Hypocentre
	for _, h := range f.hypos {
		if !h.Time.Before(from) && h.Time.Before(to) {
			out = append(out, h)
		}
	}
	return out, f.err("events")
}

func (f *fakeVolcano) Seismicity(_ context.Context, _, _ string, from, to time.Time) (*Seismicity, error) {
	s := &Seismicity{Types: []string{"VTA", "MP"}, Counts: map[string][]float64{}, EnergyJ: map[string][]float64{}}
	for t := from.Truncate(time.Hour); t.Before(to); t = t.Add(time.Hour) {
		s.Bins = append(s.Bins, t.In(time.FixedZone("WIB", 7*3600)))
		s.Counts["VTA"] = append(s.Counts["VTA"], 2)
		s.Counts["MP"] = append(s.Counts["MP"], 1)
		s.EnergyJ["VTA"] = append(s.EnergyJ["VTA"], 10)
		s.EnergyJ["MP"] = append(s.EnergyJ["MP"], 0)
	}
	return s, f.err("events")
}

func (f *fakeVolcano) Statistics(context.Context, string, string, time.Time, time.Time) (*SeismicStats, error) {
	b := 1.1
	s := &SeismicStats{MagnitudeType: "ML", Count: 240, B: &b}
	s.BSeries = append(s.BSeries, struct {
		End          time.Time `json:"end"`
		B            float64   `json:"b"`
		BUncertainty float64   `json:"b_uncertainty"`
		Mc           float64   `json:"mc"`
		N            int       `json:"n"`
	}{f.now.Add(-time.Hour), 1.1, 0.1, 0.8, 90})
	return s, f.err("events")
}

func (f *fakeVolcano) ActivityLevels(context.Context, string) (*ActivityLevels, error) {
	return f.levels, f.err("events")
}

func (f *fakeVolcano) Series(_ context.Context, sid string, _, _ time.Time, _ int) ([]SeriesPoint, error) {
	return f.seriesFor[sid], f.err("fdsnws")
}

func (f *fakeVolcano) DeformationNetwork(context.Context, string) (*DeformationNetwork, error) {
	n := &DeformationNetwork{}
	n.Volcano.ID, n.Volcano.Lon, n.Volcano.Lat, n.Volcano.ElevationM = "volcano1", 100.4457, -7.5407, 2930
	for _, s := range []struct {
		code, role string
		lon, lat   float64
	}{{"ST01", "monitoring", 100.4368, -7.5462}, {"ST02", "monitoring", 100.4621, -7.5216}, {"ST03", "monitoring", 100.471, -7.559}, {"REF1", "reference", 100.3, -7.7}} {
		n.Stations = append(n.Stations, struct {
			Code    string  `json:"code"`
			Role    string  `json:"role"`
			Lon     float64 `json:"lon"`
			Lat     float64 `json:"lat"`
			HeightM float64 `json:"height_m"`
			State   string  `json:"state"`
		}{s.code, s.role, s.lon, s.lat, 2000, "reporting"})
	}
	return n, f.err("deformation")
}

func (f *fakeVolcano) Velocities(context.Context, string, time.Time, time.Time) ([]Velocity, error) {
	return f.velocity, f.err("deformation")
}

func (f *fakeVolcano) Solutions(_ context.Context, _, station string, from, to time.Time) (*Solutions, error) {
	s := &Solutions{}
	k := 0.0
	for t := from.Truncate(24 * time.Hour).Add(12 * time.Hour); t.Before(to); t = t.Add(24 * time.Hour) {
		e, n, u := -0.1*k, 0.05*k, 0.2*k // ST01 is west of the summit: moving west is moving away
		s.T = append(s.T, t)
		s.E, s.N, s.U = append(s.E, &e), append(s.N, &n), append(s.U, &u)
		k++
	}
	return s, f.err("deformation")
}

func (f *fakeVolcano) SourceModels(context.Context, string) ([]SourceModel, error) {
	return f.models, f.err("deformation")
}

func (f *fakeVolcano) TiltStations(context.Context, string) ([]TiltStation, error) {
	return []TiltStation{{Station: "ST01", RadialAzimuth: 238, DistanceM: 1155}}, f.err("deformation")
}

func fp(v float64) *float64 { return &v }

// volcanoFixture is the twin with a volcano whose stations monitor it, deformation, streams, a catalogue and levels.
func volcanoFixture(t *testing.T) (*fixture, *fakeVolcano) {
	fx := newFixture(t)
	fx.src.set(func(f *fakeSources) {
		f.doc.Volcanoes[0].Placement = wire.Placement{Kind: wire.PlaceGeo, Lon: 100.4457, Lat: -7.5407, ElevationM: 2930}
		f.doc.Volcanoes = append(f.doc.Volcanoes, wire.Volcano{ID: "other", DisplayName: "Other"})
		for i := range f.doc.Sites {
			if f.doc.Sites[i].Kind == wire.SiteStation {
				f.doc.Sites[i].Monitors = []string{"volcano1"}
				f.doc.Sites[i].Placement.ElevationM = 1500
			}
		}
		f.doc.Sites[5].Disciplines = []string{"seismic", "deformation"}
	})
	v := &fakeVolcano{now: fx.clock, down: map[string]bool{}, seriesFor: map[string][]SeriesPoint{}}
	m := SourceModel{ID: "mdl-1", Name: "//deformation.openkaldera.org/models/mdl-1", Kind: "mogi", Title: "Summit source", CreatedAt: fx.clock.Add(-48 * time.Hour), Preferred: true,
		From: fx.clock.Add(-90 * 24 * time.Hour), To: fx.clock.Add(-48 * time.Hour)}
	m.Source.EastKm, m.Source.NorthKm, m.Source.DepthKm, m.Source.DVM3PerYr = -0.107, -0.376, 2.054, 2390340
	v.models = []SourceModel{m}
	v.velocity = []Velocity{{Station: "ST01", VE: -45.28, VN: -13.36, VU: 102.16, SE: 11.3, SN: 10.43, SU: 34.75}, {Station: "ST02", VE: 13.55, VN: 25.35, VU: 7.59, SE: 11.2, SN: 10.34, SU: 34.45}}
	v.levels = &ActivityLevels{History: []LevelChange{{Level: "waspada", At: fx.clock.Add(-40 * 24 * time.Hour)}, {Level: "siaga", At: fx.clock.Add(-2 * 24 * time.Hour)}}}
	v.levels.Current = &struct {
		Level string    `json:"level"`
		Since time.Time `json:"since"`
	}{"siaga", fx.clock.Add(-2 * 24 * time.Hour)}
	v.hypos = []Hypocentre{
		{ID: "h-old", Time: fx.clock.Add(-60 * 24 * time.Hour), Type: "VTA", Latitude: -7.54, Longitude: 100.44, DepthKm: 3},
		{ID: "h-1", Time: fx.clock.Add(-2 * 24 * time.Hour), Type: "VTA", Latitude: -7.545, Longitude: 100.45, DepthKm: 1.5, Magnitude: fp(1.2)},
		{ID: "h-2", Time: fx.clock.Add(-2 * time.Hour), Type: "VTB", Latitude: -7.541, Longitude: 100.446, DepthKm: -1.2},
	}
	for _, st := range []string{"ST01", "ST02", "ST03"} {
		var pts []SeriesPoint
		for h := 48; h > 0; h-- {
			pts = append(pts, SeriesPoint{T: fx.clock.Add(-time.Duration(h) * time.Hour), Min: fp(100), Max: fp(400)})
		}
		v.seriesFor["FDSN:XX_"+st+"_RS_U_X_Z"] = pts
		v.seriesFor["FDSN:XX_"+st+"_FI_U_X_Z"] = []SeriesPoint{{T: fx.clock.Add(-3 * time.Hour), V: fp(-1200)}}
	}
	fx.svc.Volcano = v
	ctx := context.Background()
	var tuples []authz.Tuple
	for _, st := range []string{"ST01", "ST02"} {
		for _, loc := range []string{"RS", "FI"} {
			tuples = append(tuples, authz.Tuple{User: "station:" + st, Relation: "parent", Object: "stream:XX_" + st + "_" + loc + "_U_X_Z"})
		}
	}
	tuples = append(tuples, authz.Tuple{User: "station:ST02", Relation: "parent", Object: "site:site-st02"},
		authz.Tuple{User: "volcano:volcano1", Relation: "parent", Object: "station:ST02"},
		authz.Tuple{User: authz.Platform, Relation: "parent", Object: "volcano:other"},
		authz.Tuple{User: "user:rita@x.test", Relation: "viewer", Object: "volcano:volcano1"})
	if err := fx.svc.Authz.Backend().Write(ctx, tuples, nil); err != nil {
		t.Fatal(err)
	}
	fx.poll(0)
	return fx, v
}

func TestVolcanoList(t *testing.T) {
	fx, _ := volcanoFixture(t)
	var r struct{ Volcanoes []VolcanoInfo }
	fx.must(200, "GET", "/v1/volcanoes", adminTok, nil, &r)
	if len(r.Volcanoes) != 2 || r.Volcanoes[0].ID != "volcano1" || r.Volcanoes[0].Summit == nil || r.Volcanoes[0].Stations != 5 {
		t.Fatalf("%+v", r.Volcanoes)
	}
	if r.Volcanoes[0].Level == nil || *r.Volcanoes[0].Level != "siaga" {
		t.Errorf("level: %+v", r.Volcanoes[0].Level)
	}
	fx.must(200, "GET", "/v1/volcanoes", restrictedTok, nil, &r)
	if len(r.Volcanoes) != 1 || r.Volcanoes[0].Stations != 3 {
		t.Errorf("rita reads volcano1 and so its stations, ST01, ST02 and ST04: %+v", r.Volcanoes)
	}
	fx.refused(403, "forbidden", "GET", "/v1/volcanoes", outsiderTok, nil)
	fx.refused(401, "unauthorized", "GET", "/v1/volcanoes", "", nil)
	fx.refused(404, "no such volcano", "GET", "/v1/volcanoes/nowhere/state", adminTok, nil)
	fx.refused(403, "forbidden", "GET", "/v1/volcanoes/other/state", restrictedTok, nil)
	fx.refused(403, "forbidden", "GET", "/v1/volcanoes/volcano1/state", outsiderTok, nil)
}

func TestVolcanoState(t *testing.T) {
	fx, v := volcanoFixture(t)
	var st VolcanoState
	from := fx.clock.Add(-3 * 24 * time.Hour)
	fx.must(200, "GET", "/v1/volcanoes/volcano1/state?from="+iso(from), adminTok, nil, &st)
	if st.Step != "hour" || len(st.Times) != 72 {
		t.Fatalf("step %s, %d bins", st.Step, len(st.Times))
	}
	if st.Seismicity.Status != PartOK || st.Seismicity.Total[10] != 3 || st.Seismicity.Counts["VTA"][10] != 2 {
		t.Errorf("seismicity: %+v", st.Seismicity.Total[:3])
	}
	if st.BValue.B == nil || *st.BValue.B != 1.1 || len(st.BValue.Series) != 1 {
		t.Errorf("b-value: %+v", st.BValue)
	}
	if len(st.RSAM.Stations) != 2 || st.RSAM.Stations[0].Level[71] == nil || *st.RSAM.Stations[0].Level[71] != 100 || *st.RSAM.Stations[0].Peak[71] != 400 {
		t.Errorf("rsam: %+v", st.RSAM)
	}
	if fi := st.Spectral.Stations[0].Level[69]; fi == nil || *fi != -1.2 {
		t.Errorf("the frequency index is stored ×1000: %v", fi)
	}
	if st.Deformation.Status != PartOK || len(st.Deformation.Stations) != 3 || len(st.Deformation.Models) != 1 {
		t.Fatalf("deformation: %+v", st.Deformation.Part)
	}
	var st01 StationDisplacement
	for _, d := range st.Deformation.Stations {
		if d.Station == "ST01" {
			st01 = d
		}
	}
	var last *float64
	for _, v := range st01.RadialMM {
		if v != nil {
			last = v
		}
	}
	if last == nil || *last <= 0 {
		t.Fatalf("ST01 moves away from the summit: %v", last)
	}
	if r := st.Deformation.RadialRate[71]; r == nil {
		t.Error("no radial rate")
	}
	if st.Alert.Current == nil || *st.Alert.Current != "siaga" || *st.Alert.Levels[0] != "waspada" || *st.Alert.Levels[71] != "siaga" {
		t.Errorf("alert: %+v", st.Alert.Levels)
	}
	if st.Gas.Status != PartLater || st.Thermal.Status != PartNotConfigured {
		t.Errorf("gas comes later and thermal is not configured: %s, %s", st.Gas.Status, st.Thermal.Status)
	}

	// A window over a week is binned by day; the window and step are checked.
	fx.must(200, "GET", "/v1/volcanoes/volcano1/state", adminTok, nil, &st)
	if st.Step != "day" || len(st.Times) < 30 {
		t.Errorf("default: %s, %d", st.Step, len(st.Times))
	}
	fx.refused(400, "step is hour or day", "GET", "/v1/volcanoes/volcano1/state?step=week", adminTok, nil)
	fx.refused(400, "at most 366 days", "GET", "/v1/volcanoes/volcano1/state?from="+iso(fx.clock.Add(-400*24*time.Hour)), adminTok, nil)
	fx.refused(400, "at most 2000 bins", "GET", "/v1/volcanoes/volcano1/state?step=hour&from="+iso(fx.clock.Add(-100*24*time.Hour)), adminTok, nil)

	// Rita reads the catalogue and the streams of ST01, but not deformation.
	fx.must(200, "GET", "/v1/volcanoes/volcano1/state?from="+iso(from), restrictedTok, nil, &st)
	if st.Deformation.Status != PartForbidden || len(st.Deformation.Stations) != 0 || st.Seismicity.Status != PartOK {
		t.Errorf("rita: deformation %s, seismicity %s", st.Deformation.Status, st.Seismicity.Status)
	}
	if len(st.RSAM.Stations) != 2 {
		t.Errorf("rita reads the streams of the volcano's stations: %+v", st.RSAM.Stations)
	}

	// A source that does not answer is reported, not fatal.
	v.down["deformation"] = true
	fx.svc.volcanoes = sourceCache{}
	fx.must(200, "GET", "/v1/volcanoes/volcano1/state?from="+iso(from), adminTok, nil, &st)
	if st.Deformation.Status != PartUnavailable || st.Seismicity.Status != PartOK {
		t.Errorf("deformation down: %s", st.Deformation.Status)
	}
}

func TestVolcanoScene(t *testing.T) {
	fx, _ := volcanoFixture(t)
	var sc Scene
	fx.must(200, "GET", "/v1/volcanoes/volcano1/scene", adminTok, nil, &sc)
	if !sc.Live || len(sc.Stations) != 5 || sc.Source == nil || sc.Hypocentres.Total != 2 || sc.Terrain != nil {
		t.Fatalf("stations %d, source %v, hypocentres %d", len(sc.Stations), sc.Source, sc.Hypocentres.Total)
	}
	var st01 SceneStation
	for _, s := range sc.Stations {
		if s.Code == "ST01" {
			st01 = s
		}
	}
	if st01.E > -900 || st01.Observed == nil || st01.Modelled == nil || math.Abs(st01.Modelled.VU-103.6) > 1 {
		t.Errorf("ST01: %+v %+v", st01, st01.Modelled)
	}
	if sc.Source.ElevationM != 2930-2054 {
		t.Errorf("the source is below the summit: %g", sc.Source.ElevationM)
	}
	h := sc.Hypocentres.Rows[len(sc.Hypocentres.Rows)-1]
	if h.ID != "h-2" || h.ElevationM != 1200 {
		t.Errorf("a negative depth is above sea level: %+v", h)
	}
	if len(sc.Layers) != 3 || sc.Layers[0].Status != PartLater {
		t.Errorf("layers: %+v", sc.Layers)
	}

	// Before the model was made there is no source; the hypocentre window follows at and days.
	fx.must(200, "GET", "/v1/volcanoes/volcano1/scene?days=90&at="+iso(fx.clock.Add(-5*24*time.Hour)), adminTok, nil, &sc)
	if sc.Live || sc.Source != nil || sc.Hypocentres.Total != 1 || sc.Hypocentres.Rows[0].ID != "h-old" {
		t.Errorf("as of five days ago: source %v, %d hypocentres", sc.Source, sc.Hypocentres.Total)
	}
	fx.refused(422, "in the future", "GET", "/v1/volcanoes/volcano1/scene?at="+iso(fx.clock.Add(time.Hour)), adminTok, nil)
	fx.refused(400, "days", "GET", "/v1/volcanoes/volcano1/scene?days=0", adminTok, nil)
	fx.refused(422, "no summit", "GET", "/v1/volcanoes/other/scene", adminTok, nil)

	// Rita locates the stations of the volcano that have their volcano in the model, and does not read deformation.
	fx.must(200, "GET", "/v1/volcanoes/volcano1/scene", restrictedTok, nil, &sc)
	var codes []string
	for _, s := range sc.Stations {
		codes = append(codes, s.Code)
		if s.Observed != nil || s.Modelled != nil {
			t.Errorf("rita sees deformation at %s", s.Code)
		}
	}
	if !slices.Equal(codes, []string{"ST01", "ST02", "ST04"}) || sc.Deformation.Status != PartForbidden || sc.Source != nil || sc.Hypocentres.Status != PartOK {
		t.Errorf("rita: %v %s", codes, sc.Deformation.Status)
	}
}

func TestVolcanoTerrain(t *testing.T) {
	fx, _ := volcanoFixture(t)
	var vt VolcanoTerrain
	fx.must(200, "GET", "/v1/volcanoes/volcano1/terrain", restrictedTok, nil, &vt)
	if vt.Terrain != nil || vt.Origin.ElevationM != 2930 {
		t.Errorf("without tiles: %+v", vt)
	}
	const size = 121
	b := make([]byte, size*size*2)
	for i := 0; i < size*size; i++ {
		v := uint16(500 + i%size) // heights rise to the east
		b[2*i], b[2*i+1] = byte(v>>8), byte(v)
	}
	dir := t.TempDir()
	if err := os.WriteFile(dir+"/"+tileName(vt.Origin.Lat, vt.Origin.Lon), b, 0o600); err != nil {
		t.Fatal(err)
	}
	d, err := NewDEM(dir)
	if err != nil {
		t.Fatal(err)
	}
	fx.svc.DEM = d
	fx.must(200, "GET", "/v1/volcanoes/volcano1/terrain?half_km=3&cols=21", restrictedTok, nil, &vt)
	if g := vt.Terrain; g == nil || g.Cols != 21 || g.Rows != 21 || g.E0 != -3000 || g.StepM != 300 || len(g.Height) != 441 || g.Height[0] == nil || g.Height[20] == nil || *g.Height[20] <= *g.Height[0] {
		t.Errorf("terrain: %+v", g)
	}
	for _, bad := range []string{"half_km=0", "half_km=31", "half_km=NaN", "cols=1", "cols=302", "cols=x"} {
		fx.refused(400, "a", "GET", "/v1/volcanoes/volcano1/terrain?"+bad, adminTok, nil)
	}
	fx.refused(422, "no summit", "GET", "/v1/volcanoes/other/terrain", adminTok, nil)
}

func TestForwardModel(t *testing.T) {
	fx, _ := volcanoFixture(t)
	mogiBody := map[string]any{"source": map[string]any{"kind": "mogi", "east_km": -0.107, "north_km": -0.376, "depth_km": 2.054, "dv_m3_per_yr": 2390340}}
	var res ForwardResult
	fx.must(200, "POST", "/v1/volcanoes/volcano1/forward", adminTok, mogiBody, &res)
	if len(res.Stations) != 3 || res.Deformation.Status != PartOK || res.Misfit.Stations != 2 || len(res.Tilt) != 1 {
		t.Fatalf("%+v", res)
	}
	st01 := res.Stations[0]
	if st01.Station != "ST01" || math.Abs(st01.Predicted.VU-103.61) > 1 || st01.Residual == nil || st01.Normalised == nil {
		t.Errorf("ST01: %+v", st01)
	}
	if res.Misfit.VarianceReduction < 0.5 || res.Field.Cols != 41 || len(res.Field.Up) != 41*41 {
		t.Errorf("misfit %+v, field %d", res.Misfit, len(res.Field.Up))
	}
	if res.Tilt[0].RadialMicroradPerYr <= 0 {
		t.Errorf("inflation tilts ST01 down and away: %+v", res.Tilt)
	}

	okadaBody := map[string]any{"source": map[string]any{"kind": "okada", "east_km": 0, "north_km": 0, "depth_km": 3, "strike_deg": 30, "dip_deg": 80, "length_km": 2, "width_km": 1.5, "opening_m_per_yr": 0.5, "dv_m3_per_yr": 9}}
	var ok ForwardResult
	fx.must(200, "POST", "/v1/volcanoes/volcano1/forward", adminTok, okadaBody, &ok)
	if ok.Source.DVM3PerYr != nil || ok.Stations[0].Predicted.VU == 0 {
		t.Errorf("okada: %+v", ok.Source)
	}

	for _, c := range []struct {
		status int
		msg    string
		source map[string]any
	}{
		{400, "kind is mogi or okada", map[string]any{"kind": "sill", "depth_km": 2}},
		{400, "depth_km", map[string]any{"kind": "mogi", "depth_km": 0, "dv_m3_per_yr": 1}},
		{400, "dv_m3_per_yr", map[string]any{"kind": "mogi", "depth_km": 2}},
		{400, "within 50 km", map[string]any{"kind": "mogi", "east_km": 80, "depth_km": 2, "dv_m3_per_yr": 1}},
		{400, "dip_deg", map[string]any{"kind": "okada", "depth_km": 2, "strike_deg": 0, "dip_deg": 95, "length_km": 1, "width_km": 1, "opening_m_per_yr": 1}},
		{400, "strike slip, dip slip or opening", map[string]any{"kind": "okada", "depth_km": 2, "strike_deg": 0, "dip_deg": 45, "length_km": 1, "width_km": 1}},
		{422, "above the ground", map[string]any{"kind": "okada", "depth_km": 0.5, "strike_deg": 0, "dip_deg": 90, "length_km": 1, "width_km": 2, "opening_m_per_yr": 1}},
	} {
		fx.refused(c.status, c.msg, "POST", "/v1/volcanoes/volcano1/forward", adminTok, map[string]any{"source": c.source})
	}
	fx.refused(400, "source is required", "POST", "/v1/volcanoes/volcano1/forward", adminTok, map[string]any{})
	fx.refused(400, "at least 7 days", "POST", "/v1/volcanoes/volcano1/forward", adminTok, map[string]any{"source": mogiBody["source"], "window": map[string]any{"from": iso(fx.clock.Add(-time.Hour))}})
	fx.refused(422, "future", "POST", "/v1/volcanoes/volcano1/forward", adminTok, map[string]any{"source": mogiBody["source"], "window": map[string]any{"to": iso(fx.clock.Add(48 * time.Hour))}})

	// Without deformation, the model runs at the registry's located deformation stations, with nothing to compare.
	fx.must(200, "POST", "/v1/volcanoes/volcano1/forward", restrictedTok, mogiBody, &res)
	if res.Deformation.Status != PartForbidden || len(res.Stations) != 1 || res.Stations[0].Observed != nil || res.Misfit.Stations != 0 {
		t.Errorf("rita: %+v", res)
	}
}

func TestForwardRuns(t *testing.T) {
	fx, _ := volcanoFixture(t)
	body := map[string]any{"title": "Inflating summit source", "notes": "Try deeper next", "source": map[string]any{"kind": "mogi", "east_km": 0, "north_km": 0, "depth_km": 3, "dv_m3_per_yr": 3e6}}
	fx.refused(403, "forbidden", "POST", "/v1/volcanoes/volcano1/runs", viewerTok, body)
	fx.refused(400, "title is required", "POST", "/v1/volcanoes/volcano1/runs", analystTok, map[string]any{"source": body["source"]})
	var run ForwardRun
	fx.must(201, "POST", "/v1/volcanoes/volcano1/runs", analystTok, body, &run)
	if run.Name != "//twin.openkaldera.org/forwardRuns/"+run.ID || run.CreatedBy != "ana@x.test" || len(run.Result.Stations) != 3 || run.Result.Source.Kind != "mogi" {
		t.Fatalf("%+v", run)
	}
	var list struct{ Runs []ForwardRun }
	fx.must(200, "GET", "/v1/volcanoes/volcano1/runs", viewerTok, nil, &list)
	if len(list.Runs) != 1 {
		t.Fatalf("runs: %d", len(list.Runs))
	}
	fx.must(200, "GET", "/v1/volcanoes/volcano1/runs", restrictedTok, nil, &list)
	fx.must(200, "GET", "/v1/volcanoes/other/runs", adminTok, nil, &list)
	if len(list.Runs) != 0 {
		t.Error("a run belongs to its volcano")
	}
	fx.refused(404, "no such forward-model run", "GET", "/v1/volcanoes/other/runs/"+run.ID, adminTok, nil)
	fx.must(200, "PATCH", "/v1/volcanoes/volcano1/runs/"+run.ID, analystTok, map[string]any{"title": "Renamed"}, &run)
	if run.Title != "Renamed" || run.Notes != "Try deeper next" {
		t.Errorf("patch: %+v", run)
	}
	fx.refused(400, "do not change", "PATCH", "/v1/volcanoes/volcano1/runs/"+run.ID, analystTok, map[string]any{"source": body["source"]})
	fx.refused(400, "title is required", "PATCH", "/v1/volcanoes/volcano1/runs/"+run.ID, analystTok, map[string]any{"title": " "})
	fx.refused(403, "forbidden", "DELETE", "/v1/volcanoes/volcano1/runs/"+run.ID, restrictedTok, nil)

	if err := fx.svc.Authz.Backend().Write(context.Background(), []authz.Tuple{
		{User: "user:val@x.test", Relation: "analyst", Object: "volcano:volcano1"},
		{User: "user:val@x.test", Relation: "viewer", Object: "volcano:other"},
	}, nil); err != nil {
		t.Fatal(err)
	}
	var own ForwardRun
	fx.must(201, "POST", "/v1/volcanoes/volcano1/runs", volcanoAnaTok, body, &own)
	fx.must(200, "PATCH", "/v1/volcanoes/volcano1/runs/"+own.ID, volcanoAnaTok, map[string]any{"title": "Mine"}, &own)
	fx.must(200, "GET", "/v1/volcanoes/other/runs", volcanoAnaTok, nil, &list)
	fx.refused(403, "forbidden", "POST", "/v1/volcanoes/other/runs", volcanoAnaTok, body)
	fx.must(204, "DELETE", "/v1/volcanoes/volcano1/runs/"+own.ID, volcanoAnaTok, nil, nil)
	fx.must(204, "DELETE", "/v1/volcanoes/volcano1/runs/"+run.ID, adminTok, nil, nil)
	fx.refused(404, "no such forward-model run", "GET", "/v1/volcanoes/volcano1/runs/"+run.ID, adminTok, nil)
}

func TestDEM(t *testing.T) {
	dir := t.TempDir()
	const size = 121
	b := make([]byte, size*size*2)
	for r := 0; r < size; r++ {
		for c := 0; c < size; c++ {
			v := uint16(1000 + r*10) // rows run from the north edge: heights fall to the north
			if r == 60 && c == 60 {
				v = 0x8000
			}
			b[2*(r*size+c)], b[2*(r*size+c)+1] = byte(v>>8), byte(v)
		}
	}
	if err := os.WriteFile(dir+"/S08E100.hgt", b, 0o600); err != nil {
		t.Fatal(err)
	}
	d, err := NewDEM(dir)
	if err != nil {
		t.Fatal(err)
	}
	if h, ok := d.Elevation(-7.25, 100.3); !ok || math.Abs(h-(1000+30*10)) > 1e-6 {
		t.Errorf("elevation: %g %v", h, ok)
	}
	if _, ok := d.Elevation(-7.5, 100.5); ok {
		t.Error("a hole has no height")
	}
	if _, ok := d.Elevation(-6.5, 100.5); ok {
		t.Error("no tile, no height")
	}
	g := d.grid(-7.54, 100.44, 5000, 11)
	if g == nil || g.Cols != 11 || g.Height[0] == nil || *g.Height[0] <= *g.Height[len(g.Height)-1] {
		t.Errorf("grid: %+v", g)
	}
	if _, err := NewDEM(dir + "/missing"); err == nil {
		t.Error("a missing directory is refused")
	}
}
