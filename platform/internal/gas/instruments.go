package gas

import (
	"math"
	"net/http"
	"regexp"
	"slices"

	"github.com/openkaldera/kaldera/platform/internal/api"
	"github.com/openkaldera/kaldera/platform/internal/apierr"
	"github.com/openkaldera/kaldera/platform/internal/docstore"
)

const (
	pRead     = "gas.data.read"
	pReview   = "gas.data.review"
	pImport   = "gas.data.import"
	pSamples  = "gas.samples.update"
	pSettings = "gas.settings.update"
	pWrite    = "gas.readings.write"
)

var idPattern = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,62}$`)

func volcanoField(b api.Object, required bool, cur string) string {
	v := b.Text("volcano_id", 64, required)
	if v == nil {
		return cur
	}
	if !idPattern.MatchString(*v) {
		api.BadField("volcano_id", "volcano_id must be a registry volcano id (lower-case letters, digits and dashes)")
	}
	return *v
}

func positionField(b api.Object, lon, lat *float64) {
	if v := b.Number("lon", -180, 180, false); v != nil {
		*lon = *v
	}
	if v := b.Number("lat", -90, 90, false); v != nil {
		*lat = *v
	}
}

func getInstrument(t tx, id string) Instrument {
	var x Instrument
	if !t.Get(kInstruments, id, &x) {
		api.NotFound("instrument", id)
	}
	return x
}

func allInstruments(t tx, volcano string) []Instrument {
	out := []Instrument{}
	t.List(kInstruments, docstore.Match("volcano_id", volcano), &out)
	return out
}

func getFumarole(t tx, id string) Fumarole {
	var x Fumarole
	if !t.Get(kFumaroles, id, &x) {
		api.NotFound("fumarole", id)
	}
	return x
}

func (s *Service) instrumentRoutes(mux *http.ServeMux) {
	s.handle(mux, "GET /v1/instruments", pRead, func(c *call) {
		var out []Instrument
		c.read(func(t tx) {
			out = allInstruments(t, c.Query("volcano"))
			if k := c.Query("kind"); k != "" {
				out = slices.DeleteFunc(out, func(x Instrument) bool { return x.Kind != k })
			}
		})
		c.Reply(200, map[string]any{"instruments": out})
	})
	s.handle(mux, "POST /v1/instruments", pSettings, func(c *call) {
		b := c.Object(false)
		var x Instrument
		c.write(func(t tx) {
			x = c.instrumentInput(t, b, nil)
			t.Put(kInstruments, x.ID, &x)
		})
		c.Audit("instrument created", x.Name)
		c.Reply(201, x)
	})
	s.handle(mux, "PATCH /v1/instruments/{id}", pSettings, func(c *call) {
		b := c.Object(false)
		var x Instrument
		c.write(func(t tx) {
			cur := getInstrument(t, c.Path("id"))
			x = c.instrumentInput(t, b, &cur)
			t.Put(kInstruments, x.ID, &x)
		})
		c.Audit("instrument updated", x.Name)
		c.Reply(200, x)
	})
	s.handle(mux, "DELETE /v1/instruments/{id}", pSettings, func(c *call) {
		var x Instrument
		n := 0
		c.write(func(t tx) {
			x = getInstrument(t, c.Path("id"))
			var scans []Scan
			t.List(kScans, docstore.Match("instrument_id", x.ID), &scans)
			for _, sc := range scans {
				t.Del(kScans, sc.ID)
				t.Del(kProfiles, sc.ID)
			}
			var rs []Reading
			t.List(kReadings, docstore.Match("instrument_id", x.ID), &rs)
			for _, r := range rs {
				t.Del(kReadings, r.ID)
			}
			n = len(scans) + len(rs)
			t.Del(kInstruments, x.ID)
		})
		c.Audit("instrument deleted", x.Name, "records", n)
		c.Reply(204, nil)
	})

	s.handle(mux, "GET /v1/fumaroles", pRead, func(c *call) {
		out := []Fumarole{}
		c.read(func(t tx) { t.List(kFumaroles, docstore.Match("volcano_id", c.Query("volcano")), &out) })
		c.Reply(200, map[string]any{"fumaroles": out})
	})
	s.handle(mux, "POST /v1/fumaroles", pSettings, func(c *call) {
		b := c.Object(false)
		var x Fumarole
		c.write(func(t tx) {
			x = c.fumaroleInput(b, nil)
			t.Put(kFumaroles, x.ID, &x)
		})
		c.Audit("fumarole created", x.Name)
		c.Reply(201, x)
	})
	s.handle(mux, "PATCH /v1/fumaroles/{id}", pSettings, func(c *call) {
		b := c.Object(false)
		var x Fumarole
		c.write(func(t tx) {
			cur := getFumarole(t, c.Path("id"))
			x = c.fumaroleInput(b, &cur)
			t.Put(kFumaroles, x.ID, &x)
		})
		c.Audit("fumarole updated", x.Name)
		c.Reply(200, x)
	})
	s.handle(mux, "DELETE /v1/fumaroles/{id}", pSettings, func(c *call) {
		var x Fumarole
		c.write(func(t tx) {
			x = getFumarole(t, c.Path("id"))
			var samples []Sample
			t.List(kSamples, docstore.Match("fumarole_id", x.ID).Top(1), &samples)
			if len(samples) > 0 {
				api.Refuse(apierr.GasHasSamples, "the fumarole has samples; delete or move them first")
			}
			t.Del(kFumaroles, x.ID)
		})
		c.Audit("fumarole deleted", x.Name)
		c.Reply(204, nil)
	})

	s.handle(mux, "GET /v1/thresholds", pRead, func(c *call) {
		v := c.Query("volcano")
		if v == "" {
			api.Required("volcano")
		}
		var out Thresholds
		c.read(func(t tx) { out = thresholdsOf(t, v) })
		c.Reply(200, out)
	})
	s.handle(mux, "PUT /v1/thresholds/{volcano}", pSettings, func(c *call) {
		v := c.Path("volcano")
		if !idPattern.MatchString(v) {
			api.BadField("volcano", "the volcano id is not valid")
		}
		b := c.Object(false)
		x := defaultThresholds(v)
		x.FluxWatchTD = *b.Number("flux_watch_t_d", 1, 1e6, true)
		x.FluxWarningTD = *b.Number("flux_warning_t_d", 1, 1e6, true)
		if x.FluxWarningTD <= x.FluxWatchTD {
			api.BadField("flux_warning_t_d", "flux_warning_t_d must be above flux_watch_t_d")
		}
		x.FluxWindowH = int(*b.Number("flux_window_h", 1, 48, true))
		x.RatioWindowH = int(*b.Number("ratio_window_h", 1, 48, true))
		x.BaselineDays = int(*b.Number("baseline_days", 2, 60, true))
		x.CO2SO2Jump = *b.Number("co2_so2_jump", 1.1, 20, true)
		x.CO2SO2Warning = b.Number("co2_so2_warning", 0.1, 1000, false)
		x.H2SSO2Jump = b.Number("h2s_so2_jump", 1.1, 20, false)
		x.MinGoodScans = int(*b.Number("min_good_scans", 1, 100, true))
		x.UpdatedBy, x.UpdatedAt, x.DefaultsInUse = c.Actor, ptr(c.Now), false
		c.write(func(t tx) { t.Put(kThresholds, v, &x) })
		c.Audit("thresholds set", x.Name, "flux_watch_t_d", x.FluxWatchTD, "flux_warning_t_d", x.FluxWarningTD, "co2_so2_jump", x.CO2SO2Jump)
		c.Reply(200, x)
	})
}

func thresholdsOf(t tx, volcano string) Thresholds {
	x := defaultThresholds(volcano)
	t.Get(kThresholds, volcano, &x)
	return x
}

func (c *call) instrumentInput(t tx, b api.Object, cur *Instrument) Instrument {
	isNew := cur == nil
	x := Instrument{Active: true, Origin: "manual"}
	if cur != nil {
		x = *cur
	}
	if isNew {
		id := *b.Text("id", 63, true)
		if !idPattern.MatchString(id) {
			api.BadField("id", "id must be lower-case letters, digits and dashes")
		}
		var other Instrument
		if t.Get(kInstruments, id, &other) {
			api.Refuse(apierr.AlreadyExists, "an instrument with id %s exists", id)
		}
		x.ID, x.CreatedAt = id, c.Now
		x.Kind = *b.OneOf("kind", instrumentKinds, true)
	} else if b.Has("kind") && *b.OneOf("kind", instrumentKinds, true) != x.Kind {
		api.BadField("kind", "the kind of an instrument cannot change")
	}
	x.VolcanoID = volcanoField(b, isNew, x.VolcanoID)
	if v := b.Text("display_name", 120, isNew); v != nil {
		x.DisplayName = *v
	}
	if isNew {
		if !b.Has("lon") || !b.Has("lat") {
			api.Bad("lon and lat are required")
		}
	}
	positionField(b, &x.Lon, &x.Lat)
	x.ElevationM = b.OptNumber("elevation_m", -500, 9000, x.ElevationM)
	x.Station = b.OptText("station", 64, x.Station)
	x.Active = b.Bool("active", x.Active)
	if v := b.Text("notes", 2000, false); v != nil {
		x.Notes = *v
	}
	if b.Has("scan") && b["scan"] != nil {
		if x.Kind != "scanning_doas" {
			api.BadField("scan", "only a scanning DOAS has a scan geometry")
		}
		g := api.AsObject(b["scan"], "scan")
		geo := ScanGeometry{
			PlaneBearingDeg: *g.Number("plane_bearing_deg", 0, 360, true), ConeDeg: *g.Number("cone_deg", 10, 90, true),
			MinAngleDeg: *g.Number("min_angle_deg", -90, 0, true), MaxAngleDeg: *g.Number("max_angle_deg", 0, 90, true), StepDeg: *g.Number("step_deg", 0.5, 20, true),
		}
		if geo.MaxAngleDeg-geo.MinAngleDeg < 20 {
			api.BadField("scan", "the scan must span at least 20 degrees")
		}
		x.Scan = &geo
	}
	if x.Kind == "scanning_doas" && x.Scan == nil {
		api.BadField("scan", "a scanning DOAS needs its scan geometry")
	}
	if x.Kind != "scanning_doas" {
		x.Scan = nil
	}
	x.Name = nameOf("gas_instrument", x.ID)
	x.UpdatedAt = c.Now
	return x
}

func (c *call) fumaroleInput(b api.Object, cur *Fumarole) Fumarole {
	isNew := cur == nil
	x := Fumarole{Origin: "manual"}
	if cur != nil {
		x = *cur
	} else {
		x.ID = api.NewID("fu")
		if !b.Has("lon") || !b.Has("lat") {
			api.Bad("lon and lat are required")
		}
	}
	x.VolcanoID = volcanoField(b, isNew, x.VolcanoID)
	if v := b.Text("display_name", 120, isNew); v != nil {
		x.DisplayName = *v
	}
	if v := b.Text("field", 120, false); v != nil {
		x.Field = *v
	}
	positionField(b, &x.Lon, &x.Lat)
	if v := b.Text("notes", 2000, false); v != nil {
		x.Notes = *v
	}
	x.Name = nameOf("fumarole", x.ID)
	x.UpdatedAt = c.Now
	return x
}

// bearing and distance from one position to another, for placing instruments relative to the vent.
func bearingKm(fromLon, fromLat, toLon, toLat float64) (deg, km float64) {
	p1, p2 := fromLat*math.Pi/180, toLat*math.Pi/180
	dl := (toLon - fromLon) * math.Pi / 180
	y := math.Sin(dl) * math.Cos(p2)
	x := math.Cos(p1)*math.Sin(p2) - math.Sin(p1)*math.Cos(p2)*math.Cos(dl)
	deg = math.Mod(math.Atan2(y, x)*180/math.Pi+360, 360)
	a := math.Sin((p2-p1)/2)*math.Sin((p2-p1)/2) + math.Cos(p1)*math.Cos(p2)*math.Sin(dl/2)*math.Sin(dl/2)
	km = 2 * earthR * math.Asin(math.Sqrt(a)) / 1000
	return
}
