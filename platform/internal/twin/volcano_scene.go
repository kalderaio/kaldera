package twin

import (
	"math"
	"strconv"
	"time"

	"github.com/openkaldera/kaldera/contracts/go/wire"
)

// Vel is a velocity in mm/yr with its 1σ (zero for a model).
type Vel struct {
	VE float64 `json:"ve"`
	VN float64 `json:"vn"`
	VU float64 `json:"vu"`
	SE float64 `json:"se,omitempty"`
	SN float64 `json:"sn,omitempty"`
	SU float64 `json:"su,omitempty"`
}

type SceneStation struct {
	Code        string   `json:"code"`
	Name        string   `json:"name"`
	E           float64  `json:"e_m"`
	N           float64  `json:"n_m"`
	ElevationM  float64  `json:"elevation_m"`
	Disciplines []string `json:"disciplines"`
	Observed    *Vel     `json:"observed"`
	Modelled    *Vel     `json:"modelled"`
}

type SceneHypocentre struct {
	ID         string    `json:"id"`
	Time       time.Time `json:"time"`
	Type       string    `json:"type"`
	E          float64   `json:"e_m"`
	N          float64   `json:"n_m"`
	ElevationM float64   `json:"elevation_m"`
	DepthKm    float64   `json:"depth_km"`
	Magnitude  *float64  `json:"magnitude"`
}

type Window struct {
	From time.Time `json:"from"`
	To   time.Time `json:"to"`
}

type SceneSource struct {
	ModelMark
	E          float64 `json:"e_m"`
	N          float64 `json:"n_m"`
	ElevationM float64 `json:"elevation_m"`
	SigmaE     float64 `json:"sigma_e_m"`
	SigmaN     float64 `json:"sigma_n_m"`
	SigmaDepth float64 `json:"sigma_depth_m"`
	Window     Window  `json:"window"`
	WRMS       float64 `json:"wrms_mm_yr"`
	VR         float64 `json:"variance_reduction"`
}

type Layer struct {
	ID     string `json:"id"`
	Status string `json:"status"`
}

type Scene struct {
	Volcano          VolcanoInfo    `json:"volcano"`
	At               time.Time      `json:"at"`
	Live             bool           `json:"live"`
	HypocentreWindow Window         `json:"hypocentre_window"`
	VelocityWindow   Window         `json:"velocity_window"`
	Terrain          *Terrain       `json:"terrain"`
	Stations         []SceneStation `json:"stations"`
	// HiddenStations are the stations the caller may see but not locate.
	HiddenStations int `json:"hidden_stations"`
	Hypocentres    struct {
		Part
		Total int               `json:"total"`
		Rows  []SceneHypocentre `json:"rows"`
	} `json:"hypocentres"`
	Deformation Part         `json:"deformation"`
	Source      *SceneSource `json:"source"`
	Layers      []Layer      `json:"layers"`
}

const maxSceneHypocentres = 3000

func (s *Service) getVolcanoScene(c *volcanoCall) (int, any, error) {
	now := s.now()
	at := now
	if v := c.r.URL.Query().Get("at"); v != "" {
		t, err := time.Parse(time.RFC3339Nano, v)
		if err != nil {
			return 0, nil, fail(400, "at is not an RFC 3339 time")
		}
		if t.After(now.Add(time.Minute)) {
			return 0, nil, fail(422, "at is in the future")
		}
		if t.Before(now.Add(-5 * 366 * 24 * time.Hour)) {
			return 0, nil, fail(422, "at is more than five years ago")
		}
		at = t.UTC()
	}
	days := 30
	if v := c.r.URL.Query().Get("days"); v != "" {
		d, err := strconv.Atoi(v)
		if err != nil || d < 1 || d > 365 {
			return 0, nil, fail(400, "days is a whole number from 1 to 365")
		}
		days = d
	}
	summit := summitOf(c.volcano)
	if summit == nil {
		return 0, nil, fail(422, "the volcano has no summit position in the registry")
	}
	ctx := c.ctx()
	doc := s.doc()
	sc := &Scene{
		Volcano: s.volcanoInfo(ctx, doc, c.volcano, c.access), At: at, Live: now.Sub(at) < time.Minute,
		HypocentreWindow: Window{at.Add(-time.Duration(days) * 24 * time.Hour), at},
		VelocityWindow:   Window{at.Add(-90 * 24 * time.Hour), at},
		Stations:         []SceneStation{},
		Layers:           []Layer{{"dome", PartLater}, {"lahar_paths", PartLater}, {"ash_fall", PartLater}},
	}
	sc.Hypocentres.Rows = []SceneHypocentre{}

	// Stations: the registry's, where the caller may see and locate them; deformation's positions fill in for
	// deformation readers.
	byCode := map[string]int{}
	for _, st := range volcanoStations(doc, c.volcano.ID) {
		n := Node{Kind: "station", Station: st.Code, SiteID: st.ID, Restricted: st.Classification == wire.ClassRestricted}
		if !c.access.view.node(n) {
			continue
		}
		if !c.access.view.locate(n) || st.Placement.Kind != wire.PlaceGeo {
			sc.HiddenStations++
			continue
		}
		e, nn := toLocal(st.Placement.Lon, st.Placement.Lat, summit.Lon, summit.Lat)
		byCode[st.Code] = len(sc.Stations)
		sc.Stations = append(sc.Stations, SceneStation{Code: st.Code, Name: st.DisplayName, E: round(e, 1), N: round(nn, 1), ElevationM: st.Placement.ElevationM, Disciplines: append([]string{}, st.Disciplines...)})
	}

	var model *SourceModel
	if !c.access.deformation {
		sc.Deformation = Part{PartForbidden}
	} else if net, err := s.deformationFor(ctx, c.volcano.ID); err != nil {
		sc.Deformation = partFor(true, err)
	} else {
		sc.Deformation = Part{PartOK}
		for _, st := range net.Stations {
			if st.Role != "monitoring" {
				continue
			}
			if _, ok := byCode[st.Code]; ok {
				continue
			}
			e, n := toLocal(st.Lon, st.Lat, summit.Lon, summit.Lat)
			byCode[st.Code] = len(sc.Stations)
			sc.Stations = append(sc.Stations, SceneStation{Code: st.Code, Name: st.Code, E: round(e, 1), N: round(n, 1), ElevationM: st.HeightM, Disciplines: []string{"deformation"}})
		}
		if vs, err := s.velocities(ctx, c.volcano.ID, sc.VelocityWindow.From.Truncate(time.Hour), at.Truncate(time.Hour)); err == nil {
			for _, v := range vs {
				if i, ok := byCode[v.Station]; ok {
					vv := Vel{VE: v.VE, VN: v.VN, VU: v.VU, SE: v.SE, SN: v.SN, SU: v.SU}
					sc.Stations[i].Observed = &vv
				}
			}
		} else {
			sc.Deformation = partFor(true, err)
		}
		if models, err := s.sourceModels(ctx, c.volcano.ID); err == nil {
			model = modelAsOf(models, at)
		}
	}
	if model != nil {
		src := sourceInFrame(*model, summit)
		sc.Source = &src
		for i := range sc.Stations {
			st := &sc.Stations[i]
			ue, un, uu := mogi(src.E, src.N, summit.ElevationM-src.ElevationM, model.Source.DVM3PerYr, st.E, st.N)
			st.Modelled = &Vel{VE: round(ue*1000, 2), VN: round(un*1000, 2), VU: round(uu*1000, 2)}
		}
	}

	if !c.access.catalogue {
		sc.Hypocentres.Part = Part{PartForbidden}
	} else {
		rows, err := fetch(s, key("hypocentres", c.volcano.ID, sc.HypocentreWindow.From.Truncate(time.Minute), at.Truncate(time.Minute)), func() ([]Hypocentre, error) {
			return s.vsrc().Hypocentres(ctx, s.catalogue(), c.volcano.ID, sc.HypocentreWindow.From, at)
		})
		sc.Hypocentres.Part = partFor(true, err)
		sc.Hypocentres.Total = len(rows)
		start := max(0, len(rows)-maxSceneHypocentres)
		for _, h := range rows[start:] {
			e, n := toLocal(h.Longitude, h.Latitude, summit.Lon, summit.Lat)
			sc.Hypocentres.Rows = append(sc.Hypocentres.Rows, SceneHypocentre{ID: h.ID, Time: h.Time, Type: h.Type, E: round(e, 1), N: round(n, 1), ElevationM: round(-h.DepthKm*1000, 1), DepthKm: h.DepthKm, Magnitude: h.Magnitude})
		}
	}

	if s.DEM != nil {
		half := 6000.0
		for _, st := range sc.Stations {
			half = math.Max(half, math.Hypot(st.E, st.N)*1.25)
		}
		sc.Terrain = s.DEM.grid(summit.Lat, summit.Lon, math.Min(half, 25000), 81)
	}
	return 200, sc, nil
}

// modelAsOf is the source model a reader would have quoted at a time: the preferred run if it existed then,
// otherwise the newest run made by then.
func modelAsOf(models []SourceModel, at time.Time) *SourceModel {
	var newest *SourceModel
	for i := range models {
		m := &models[i]
		if m.Kind != "mogi" || m.CreatedAt.After(at) {
			continue
		}
		if m.Preferred {
			return m
		}
		if newest == nil || m.CreatedAt.After(newest.CreatedAt) {
			newest = m
		}
	}
	return newest
}

// sourceInFrame places a source model in the scene: its depth is below the summit, as the deformation service fits.
func sourceInFrame(m SourceModel, summit *GeoPoint) SceneSource {
	return SceneSource{
		ModelMark: modelMark(m), E: round(m.Source.EastKm*1000, 1), N: round(m.Source.NorthKm*1000, 1),
		ElevationM: round(summit.ElevationM-m.Source.DepthKm*1000, 1),
		SigmaE:     round(m.Source.Sigma.EastKm*1000, 1), SigmaN: round(m.Source.Sigma.NorthKm*1000, 1), SigmaDepth: round(m.Source.Sigma.DepthKm*1000, 1),
		Window: Window{m.From, m.To}, WRMS: m.Fit.WRMSmmYr, VR: m.Fit.VarianceReduction,
	}
}
