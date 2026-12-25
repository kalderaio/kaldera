package gas

import (
	"math"
	"net/http"
	"regexp"
	"slices"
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

func (b obj) volcano(required bool, cur string) string {
	v := b.text("volcano_id", 64, required)
	if v == nil {
		return cur
	}
	if !idPattern.MatchString(*v) {
		bad("volcano_id must be a registry volcano id (lower-case letters, digits and dashes)")
	}
	return *v
}

func (b obj) position(lon, lat *float64) {
	if v := b.number("lon", -180, 180, false); v != nil {
		*lon = *v
	}
	if v := b.number("lat", -90, 90, false); v != nil {
		*lat = *v
	}
}

func getInstrument(t tx, id string) Instrument {
	var x Instrument
	if !t.get(kInstruments, id, &x) {
		notFound("instrument", id)
	}
	return x
}

func allInstruments(t tx, volcano string) []Instrument {
	out := []Instrument{}
	t.list(kInstruments, eq("volcano_id", volcano), &out)
	return out
}

func getFumarole(t tx, id string) Fumarole {
	var x Fumarole
	if !t.get(kFumaroles, id, &x) {
		notFound("fumarole", id)
	}
	return x
}

func (s *Service) instrumentRoutes(mux *http.ServeMux) {
	s.handle(mux, "GET /v1/instruments", pRead, func(c *call) {
		var out []Instrument
		c.read(func(t tx) {
			out = allInstruments(t, c.query("volcano"))
			if k := c.query("kind"); k != "" {
				out = slices.DeleteFunc(out, func(x Instrument) bool { return x.Kind != k })
			}
		})
		c.reply(200, map[string]any{"instruments": out})
	})
	s.handle(mux, "POST /v1/instruments", pSettings, func(c *call) {
		b := c.body(false)
		var x Instrument
		c.write(func(t tx) {
			x = c.instrumentInput(t, b, nil)
			t.put(kInstruments, x.ID, &x)
		})
		c.audit("instrument created", x.Name)
		c.reply(201, x)
	})
	s.handle(mux, "PATCH /v1/instruments/{id}", pSettings, func(c *call) {
		b := c.body(false)
		var x Instrument
		c.write(func(t tx) {
			cur := getInstrument(t, c.path("id"))
			x = c.instrumentInput(t, b, &cur)
			t.put(kInstruments, x.ID, &x)
		})
		c.audit("instrument updated", x.Name)
		c.reply(200, x)
	})
	s.handle(mux, "DELETE /v1/instruments/{id}", pSettings, func(c *call) {
		var x Instrument
		n := 0
		c.write(func(t tx) {
			x = getInstrument(t, c.path("id"))
			var scans []Scan
			t.list(kScans, eq("instrument_id", x.ID), &scans)
			for _, sc := range scans {
				t.del(kScans, sc.ID)
				t.del(kProfiles, sc.ID)
			}
			var rs []Reading
			t.list(kReadings, eq("instrument_id", x.ID), &rs)
			for _, r := range rs {
				t.del(kReadings, r.ID)
			}
			n = len(scans) + len(rs)
			t.del(kInstruments, x.ID)
		})
		c.audit("instrument deleted", x.Name, "records", n)
		c.reply(204, nil)
	})

	s.handle(mux, "GET /v1/fumaroles", pRead, func(c *call) {
		out := []Fumarole{}
		c.read(func(t tx) { t.list(kFumaroles, eq("volcano_id", c.query("volcano")), &out) })
		c.reply(200, map[string]any{"fumaroles": out})
	})
	s.handle(mux, "POST /v1/fumaroles", pSettings, func(c *call) {
		b := c.body(false)
		var x Fumarole
		c.write(func(t tx) {
			x = c.fumaroleInput(b, nil)
			t.put(kFumaroles, x.ID, &x)
		})
		c.audit("fumarole created", x.Name)
		c.reply(201, x)
	})
	s.handle(mux, "PATCH /v1/fumaroles/{id}", pSettings, func(c *call) {
		b := c.body(false)
		var x Fumarole
		c.write(func(t tx) {
			cur := getFumarole(t, c.path("id"))
			x = c.fumaroleInput(b, &cur)
			t.put(kFumaroles, x.ID, &x)
		})
		c.audit("fumarole updated", x.Name)
		c.reply(200, x)
	})
	s.handle(mux, "DELETE /v1/fumaroles/{id}", pSettings, func(c *call) {
		var x Fumarole
		c.write(func(t tx) {
			x = getFumarole(t, c.path("id"))
			var samples []Sample
			t.list(kSamples, eq("fumarole_id", x.ID).top(1), &samples)
			if len(samples) > 0 {
				conflict("the fumarole has samples; delete or move them first")
			}
			t.del(kFumaroles, x.ID)
		})
		c.audit("fumarole deleted", x.Name)
		c.reply(204, nil)
	})

	s.handle(mux, "GET /v1/thresholds", pRead, func(c *call) {
		v := c.query("volcano")
		if v == "" {
			bad("volcano is required")
		}
		var out Thresholds
		c.read(func(t tx) { out = thresholdsOf(t, v) })
		c.reply(200, out)
	})
	s.handle(mux, "PUT /v1/thresholds/{volcano}", pSettings, func(c *call) {
		v := c.path("volcano")
		if !idPattern.MatchString(v) {
			bad("the volcano id is not valid")
		}
		b := c.body(false)
		x := defaultThresholds(v)
		x.FluxWatchTD = *b.number("flux_watch_t_d", 1, 1e6, true)
		x.FluxWarningTD = *b.number("flux_warning_t_d", 1, 1e6, true)
		if x.FluxWarningTD <= x.FluxWatchTD {
			bad("flux_warning_t_d must be above flux_watch_t_d")
		}
		x.FluxWindowH = int(*b.number("flux_window_h", 1, 48, true))
		x.RatioWindowH = int(*b.number("ratio_window_h", 1, 48, true))
		x.BaselineDays = int(*b.number("baseline_days", 2, 60, true))
		x.CO2SO2Jump = *b.number("co2_so2_jump", 1.1, 20, true)
		x.CO2SO2Warning = b.number("co2_so2_warning", 0.1, 1000, false)
		x.H2SSO2Jump = b.number("h2s_so2_jump", 1.1, 20, false)
		x.MinGoodScans = int(*b.number("min_good_scans", 1, 100, true))
		x.UpdatedBy, x.UpdatedAt, x.DefaultsInUse = c.actor, ptr(c.now), false
		c.write(func(t tx) { t.put(kThresholds, v, &x) })
		c.audit("thresholds set", x.Name, "flux_watch_t_d", x.FluxWatchTD, "flux_warning_t_d", x.FluxWarningTD, "co2_so2_jump", x.CO2SO2Jump)
		c.reply(200, x)
	})
}

func thresholdsOf(t tx, volcano string) Thresholds {
	x := defaultThresholds(volcano)
	t.get(kThresholds, volcano, &x)
	return x
}

func (c *call) instrumentInput(t tx, b obj, cur *Instrument) Instrument {
	isNew := cur == nil
	x := Instrument{Active: true, Origin: "manual"}
	if cur != nil {
		x = *cur
	}
	if isNew {
		id := *b.text("id", 63, true)
		if !idPattern.MatchString(id) {
			bad("id must be lower-case letters, digits and dashes")
		}
		var other Instrument
		if t.get(kInstruments, id, &other) {
			conflict("an instrument with id %s exists", id)
		}
		x.ID, x.CreatedAt = id, c.now
		x.Kind = *b.oneOf("kind", instrumentKinds, true)
	} else if b.has("kind") && *b.oneOf("kind", instrumentKinds, true) != x.Kind {
		bad("the kind of an instrument cannot change")
	}
	x.VolcanoID = b.volcano(isNew, x.VolcanoID)
	if v := b.text("display_name", 120, isNew); v != nil {
		x.DisplayName = *v
	}
	if isNew {
		if !b.has("lon") || !b.has("lat") {
			bad("lon and lat are required")
		}
	}
	b.position(&x.Lon, &x.Lat)
	x.ElevationM = b.optNumber("elevation_m", -500, 9000, x.ElevationM)
	x.Station = b.optText("station", 64, x.Station)
	x.Active = b.boolean("active", x.Active)
	if v := b.text("notes", 2000, false); v != nil {
		x.Notes = *v
	}
	if b.has("scan") && b["scan"] != nil {
		if x.Kind != "scanning_doas" {
			bad("only a scanning DOAS has a scan geometry")
		}
		g := asObj(b["scan"], "scan")
		geo := ScanGeometry{
			PlaneBearingDeg: *g.number("plane_bearing_deg", 0, 360, true), ConeDeg: *g.number("cone_deg", 10, 90, true),
			MinAngleDeg: *g.number("min_angle_deg", -90, 0, true), MaxAngleDeg: *g.number("max_angle_deg", 0, 90, true), StepDeg: *g.number("step_deg", 0.5, 20, true),
		}
		if geo.MaxAngleDeg-geo.MinAngleDeg < 20 {
			bad("the scan must span at least 20 degrees")
		}
		x.Scan = &geo
	}
	if x.Kind == "scanning_doas" && x.Scan == nil {
		bad("a scanning DOAS needs its scan geometry")
	}
	if x.Kind != "scanning_doas" {
		x.Scan = nil
	}
	x.Name = nameOf("gas_instrument", x.ID)
	x.UpdatedAt = c.now
	return x
}

func (c *call) fumaroleInput(b obj, cur *Fumarole) Fumarole {
	isNew := cur == nil
	x := Fumarole{Origin: "manual"}
	if cur != nil {
		x = *cur
	} else {
		x.ID = newID("fu")
		if !b.has("lon") || !b.has("lat") {
			bad("lon and lat are required")
		}
	}
	x.VolcanoID = b.volcano(isNew, x.VolcanoID)
	if v := b.text("display_name", 120, isNew); v != nil {
		x.DisplayName = *v
	}
	if v := b.text("field", 120, false); v != nil {
		x.Field = *v
	}
	b.position(&x.Lon, &x.Lat)
	if v := b.text("notes", 2000, false); v != nil {
		x.Notes = *v
	}
	x.Name = nameOf("fumarole", x.ID)
	x.UpdatedAt = c.now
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
