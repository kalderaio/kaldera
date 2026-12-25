package lahar

import (
	"net/http"
	"slices"
	"sort"
	"strings"
)

const (
	pRead     = "lahar.status.read"
	pSettings = "lahar.settings.update"
)

func getRiver(t tx, id string) *River {
	var r River
	if !t.get(kRivers, id, &r) {
		notFound("river", id)
	}
	return &r
}

func allRivers(t tx, volcano string) []River {
	var rs []River
	where := map[string]string{}
	if volcano != "" {
		where["volcano_id"] = volcano
	}
	t.list(kRivers, where, &rs)
	sort.SliceStable(rs, func(i, j int) bool {
		return rs[i].CreatedAt.Before(rs[j].CreatedAt) || (rs[i].CreatedAt.Equal(rs[j].CreatedAt) && rs[i].ID < rs[j].ID)
	})
	return rs
}

func allPoints(t tx, river string) []Point {
	var ps []Point
	where := map[string]string{}
	if river != "" {
		where["river_id"] = river
	}
	t.list(kPoints, where, &ps)
	sort.SliceStable(ps, func(i, j int) bool { return ps[i].DistanceKm < ps[j].DistanceKm })
	return ps
}

func allGauges(t tx) []Gauge {
	var gs []Gauge
	t.list(kGauges, nil, &gs)
	return gs
}

func allDetectors(t tx, river string) []Detector {
	var ds []Detector
	where := map[string]string{}
	if river != "" {
		where["river_id"] = river
	}
	t.list(kDetectors, where, &ds)
	sort.SliceStable(ds, func(i, j int) bool { return ds[i].DistanceKm < ds[j].DistanceKm })
	return ds
}

func allFlowEvents(t tx, river string) []FlowEvent {
	var es []FlowEvent
	where := map[string]string{}
	if river != "" {
		where["river_id"] = river
	}
	t.list(kFlowEvents, where, &es)
	return es
}

func allLahars(t tx, river string) []Lahar {
	var ls []Lahar
	where := map[string]string{}
	if river != "" {
		where["river_id"] = river
	}
	t.list(kLahars, where, &ls)
	return ls
}

func (s *Service) configRoutes(mux *http.ServeMux) {
	s.handle(mux, "GET /v1/rivers", pRead, func(c *call) {
		var out []River
		c.read(func(t tx) { out = allRivers(t, c.query("volcano")) })
		c.reply(200, map[string]any{"rivers": nz(out)})
	})
	s.handle(mux, "GET /v1/rivers/{id}", pRead, func(c *call) {
		var out *River
		c.read(func(t tx) { out = getRiver(t, c.path("id")) })
		c.reply(200, out)
	})
	s.handle(mux, "POST /v1/rivers", pSettings, func(c *call) {
		b := c.body(false)
		name := *b.text("display_name", 80, true)
		volcano := *b.text("volcano_id", 80, true)
		channel := b.coords("channel", false)
		if channel == nil {
			bad("channel is required")
		}
		catchment := b.coords("catchment", true)
		if catchment == nil {
			bad("catchment is required")
		}
		sector := ""
		if v := b.text("sector", 8, false); v != nil {
			sector = *v
		}
		if sector == "" {
			sector = compass8(bearing(channel[0], channel[len(channel)-1]))
		}
		r := River{ID: newID("rv"), VolcanoID: volcano, DisplayName: name, Sector: sector, Channel: channel, Catchment: catchment,
			Deposit: Deposit{Source: "estimate"}, Thresholds: DefaultThresholds(), Warning: WarningSetup{GroupIDs: []string{}, Area: name},
			CreatedAt: c.now, UpdatedAt: c.now}
		if b.has("deposit") {
			r.Deposit = c.deposit(b)
		}
		r.Name = nameOf("lahar_river", r.ID)
		c.write(func(t tx) {
			uniqueRiver(t, r.VolcanoID, r.ID, name)
			t.put(kRivers, r.ID, &r)
		})
		c.audit("river created", r.Name, "display_name", name)
		c.reply(201, r)
	})
	s.handle(mux, "PATCH /v1/rivers/{id}", pSettings, func(c *call) {
		b := c.body(false)
		var r *River
		c.write(func(t tx) {
			r = getRiver(t, c.path("id"))
			if v := b.text("display_name", 80, false); v != nil {
				if *v == "" {
					bad("display_name is required")
				}
				uniqueRiver(t, r.VolcanoID, r.ID, *v)
				r.DisplayName = *v
			}
			if v := b.text("sector", 8, false); v != nil {
				r.Sector = *v
			}
			if v := b.coords("channel", false); v != nil {
				r.Channel = v
			}
			if v := b.coords("catchment", true); v != nil {
				r.Catchment = v
			}
			if b.has("deposit") {
				r.Deposit = c.deposit(b)
			}
			r.UpdatedAt = c.now
			t.put(kRivers, r.ID, r)
		})
		c.audit("river updated", r.Name)
		c.reply(200, r)
	})
	s.handle(mux, "PUT /v1/rivers/{id}/thresholds", pSettings, func(c *call) {
		th := validThresholds(c.body(false))
		var r *River
		c.write(func(t tx) {
			r = getRiver(t, c.path("id"))
			r.Thresholds = th
			r.UpdatedAt = c.now
			t.put(kRivers, r.ID, r)
		})
		c.audit("thresholds set", r.Name, "thresholds", th)
		c.reply(200, r)
	})
	s.handle(mux, "PUT /v1/rivers/{id}/warning", pSettings, func(c *call) {
		b := c.body(false)
		w := WarningSetup{TemplateID: b.optText("template_id", 200, nil), GroupIDs: b.strings("group_ids", 20), Area: deref(b.text("area", 300, false))}
		if w.GroupIDs == nil {
			w.GroupIDs = []string{}
		}
		var r *River
		c.write(func(t tx) {
			r = getRiver(t, c.path("id"))
			r.Warning = w
			r.UpdatedAt = c.now
			t.put(kRivers, r.ID, r)
		})
		c.audit("warning setup set", r.Name)
		c.reply(200, r)
	})
	s.handle(mux, "DELETE /v1/rivers/{id}", pSettings, func(c *call) {
		var r *River
		c.write(func(t tx) {
			r = getRiver(t, c.path("id"))
			if len(allLahars(t, r.ID)) > 0 || len(allFlowEvents(t, r.ID)) > 0 {
				conflict("the river has recorded lahars or flow detections; they keep its history, so it cannot be deleted")
			}
			for _, p := range allPoints(t, r.ID) {
				t.del(kPoints, p.ID)
			}
			for _, d := range allDetectors(t, r.ID) {
				t.del(kDetectors, d.ID)
				t.dropReadings("detector:" + d.ID)
			}
			for _, g := range allGauges(t) {
				if i := slices.Index(g.RiverIDs, r.ID); i >= 0 {
					g.RiverIDs = slices.Delete(g.RiverIDs, i, i+1)
					t.put(kGauges, g.ID, &g)
				}
			}
			t.del(kAlarms, r.ID)
			t.del(kRivers, r.ID)
		})
		c.audit("river deleted", r.Name)
		c.reply(204, nil)
	})

	s.handle(mux, "GET /v1/points", pRead, func(c *call) {
		var out []Point
		c.read(func(t tx) { out = allPoints(t, c.query("river")) })
		c.reply(200, map[string]any{"points": nz(out)})
	})
	s.handle(mux, "POST /v1/points", pSettings, func(c *call) {
		b := c.body(false)
		var p Point
		c.write(func(t tx) {
			p = pointInput(t, b, nil)
			t.put(kPoints, p.ID, &p)
		})
		c.audit("point created", p.Name)
		c.reply(201, p)
	})
	s.handle(mux, "PATCH /v1/points/{id}", pSettings, func(c *call) {
		b := c.body(false)
		var p Point
		c.write(func(t tx) {
			var cur Point
			if !t.get(kPoints, c.path("id"), &cur) {
				notFound("point", c.path("id"))
			}
			p = pointInput(t, b, &cur)
			t.put(kPoints, p.ID, &p)
		})
		c.audit("point updated", p.Name)
		c.reply(200, p)
	})
	s.handle(mux, "DELETE /v1/points/{id}", pSettings, func(c *call) {
		c.write(func(t tx) {
			var cur Point
			if !t.get(kPoints, c.path("id"), &cur) {
				notFound("point", c.path("id"))
			}
			t.del(kPoints, cur.ID)
		})
		c.audit("point deleted", nameOf("lahar_point", c.path("id")))
		c.reply(204, nil)
	})

	s.handle(mux, "GET /v1/gauges", pRead, func(c *call) {
		var out []Gauge
		c.read(func(t tx) { out = allGauges(t) })
		c.reply(200, map[string]any{"gauges": nz(out)})
	})
	s.handle(mux, "POST /v1/gauges", pSettings, func(c *call) {
		b := c.body(false)
		var g Gauge
		c.write(func(t tx) {
			g = gaugeInput(t, b, nil)
			t.put(kGauges, g.ID, &g)
		})
		c.audit("gauge created", g.Name)
		c.reply(201, g)
	})
	s.handle(mux, "PATCH /v1/gauges/{id}", pSettings, func(c *call) {
		b := c.body(false)
		var g Gauge
		c.write(func(t tx) {
			var cur Gauge
			if !t.get(kGauges, c.path("id"), &cur) {
				notFound("gauge", c.path("id"))
			}
			g = gaugeInput(t, b, &cur)
			t.put(kGauges, g.ID, &g)
		})
		c.audit("gauge updated", g.Name)
		c.reply(200, g)
	})
	s.handle(mux, "DELETE /v1/gauges/{id}", pSettings, func(c *call) {
		c.write(func(t tx) {
			var cur Gauge
			if !t.get(kGauges, c.path("id"), &cur) {
				notFound("gauge", c.path("id"))
			}
			t.del(kGauges, cur.ID)
			t.dropReadings("gauge:" + cur.ID)
		})
		c.audit("gauge deleted", nameOf("rain_gauge", c.path("id")))
		c.reply(204, nil)
	})

	s.handle(mux, "GET /v1/detectors", pRead, func(c *call) {
		var out []Detector
		c.read(func(t tx) { out = allDetectors(t, c.query("river")) })
		c.reply(200, map[string]any{"detectors": nz(out)})
	})
	s.handle(mux, "POST /v1/detectors", pSettings, func(c *call) {
		b := c.body(false)
		var d Detector
		c.write(func(t tx) {
			d = detectorInput(t, b, nil)
			t.put(kDetectors, d.ID, &d)
		})
		c.audit("detector created", d.Name)
		c.reply(201, d)
	})
	s.handle(mux, "PATCH /v1/detectors/{id}", pSettings, func(c *call) {
		b := c.body(false)
		var d Detector
		c.write(func(t tx) {
			var cur Detector
			if !t.get(kDetectors, c.path("id"), &cur) {
				notFound("detector", c.path("id"))
			}
			d = detectorInput(t, b, &cur)
			t.put(kDetectors, d.ID, &d)
		})
		c.audit("detector updated", d.Name)
		c.reply(200, d)
	})
	s.handle(mux, "DELETE /v1/detectors/{id}", pSettings, func(c *call) {
		c.write(func(t tx) {
			var cur Detector
			if !t.get(kDetectors, c.path("id"), &cur) {
				notFound("detector", c.path("id"))
			}
			for _, e := range allFlowEvents(t, cur.RiverID) {
				for _, st := range e.Stations {
					if st.DetectorID == cur.ID {
						conflict("the detector saw recorded flow events; set it inactive instead")
					}
				}
			}
			t.del(kDetectors, cur.ID)
			t.dropReadings("detector:" + cur.ID)
		})
		c.audit("detector deleted", nameOf("flow_detector", c.path("id")))
		c.reply(204, nil)
	})
}

func (c *call) deposit(b obj) Deposit {
	d := asObj(b["deposit"], "deposit")
	return Deposit{VolumeM3: d.number("volume_m3", 0, 1e10, false), Source: *d.oneOf("source", depositSources, true),
		AsOf: c.time(d, "as_of", false), Note: deref(d.text("note", 500, false))}
}

func uniqueRiver(t tx, volcano, id, name string) {
	for _, r := range allRivers(t, volcano) {
		if r.ID != id && strings.EqualFold(r.DisplayName, name) {
			conflict("a river named %s already exists at this volcano", name)
		}
	}
}

func validThresholds(b obj) Thresholds {
	pair := func(key string, hi float64) Pair {
		p := b.sub(key)
		w, x := *p.number("watch", 0, hi, true), *p.number("warning", 0, hi, true)
		if w >= x {
			bad("%s: watch must be below warning", key)
		}
		return Pair{w, x}
	}
	var th Thresholds
	th.Rain1h = pair("rain_1h_mm", 500)
	th.Rain3h = pair("rain_3h_mm", 1000)
	th.Rain24h = pair("rain_24h_mm", 2000)
	th.Event = pair("event_total_mm", 2000)
	id := b.sub("id_curve")
	curve := func(k string) Curve {
		if !id.has(k) || id[k] == nil {
			bad("id_curve.%s is required", k)
		}
		c := asObj(id[k], "id_curve."+k)
		return Curve{*c.number("a", 0.1, 500, true), *c.number("b", 0.01, 2, true)}
	}
	th.IDCurve.Watch, th.IDCurve.Warning = curve("watch"), curve("warning")
	if th.IDCurve.Watch.A >= th.IDCurve.Warning.A {
		bad("id_curve: the watch curve must lie below the warning curve (smaller a)")
	}
	f := b.sub("flow")
	th.Flow = FlowThreshold{Watch: *f.number("watch", 0, 1e6, true), Detection: *f.number("detection", 0, 1e6, true), MinDuration: *f.number("min_duration_s", 0, 3600, true)}
	if th.Flow.Watch >= th.Flow.Detection {
		bad("flow: watch must be below detection")
	}
	return th
}

// placed is where something along a river sits: given lon/lat, or on the channel at its distance.
func placed(b obj, river *River, km float64, moved bool, curLon, curLat float64) (float64, float64) {
	lon, lat := b.number("lon", -180, 180, false), b.number("lat", -90, 90, false)
	if lon != nil && lat != nil {
		return *lon, *lat
	}
	if moved {
		p := along(river.Channel, km)
		return p[0], p[1]
	}
	return curLon, curLat
}

func pointInput(t tx, b obj, cur *Point) Point {
	isNew := cur == nil
	p := Point{}
	if cur != nil {
		p = *cur
	}
	if v := b.text("river_id", 80, isNew); v != nil {
		p.RiverID = *v
	}
	river := getRiver(t, p.RiverID)
	if v := b.text("display_name", 80, isNew); v != nil {
		if *v == "" {
			bad("display_name is required")
		}
		p.DisplayName = *v
	}
	if v := b.number("distance_km", 0, 150, isNew); v != nil {
		p.DistanceKm = *v
	}
	if v := b.oneOf("kind", pointKinds, isNew); v != nil {
		p.Kind = *v
	}
	moved := isNew || p.DistanceKm != cur.DistanceKm || p.RiverID != cur.RiverID
	p.Lon, p.Lat = placed(b, river, p.DistanceKm, moved, p.Lon, p.Lat)
	p.Population = b.optNumber("population", 0, 1e7, p.Population)
	if v := b.text("note", 500, false); v != nil {
		p.Note = *v
	}
	if isNew {
		p.ID = newID("pt")
		p.Name = nameOf("lahar_point", p.ID)
	}
	return p
}

func gaugeInput(t tx, b obj, cur *Gauge) Gauge {
	isNew := cur == nil
	g := Gauge{Active: true, RiverIDs: []string{}}
	if cur != nil {
		g = *cur
	}
	if ids := b.strings("river_ids", 50); ids != nil {
		for _, id := range ids {
			getRiver(t, id)
		}
		g.RiverIDs = ids
	}
	if v := b.text("display_name", 80, isNew); v != nil {
		if *v == "" {
			bad("display_name is required")
		}
		g.DisplayName = *v
	}
	g.SiteID = b.optText("site_id", 80, g.SiteID)
	g.InstrumentID = b.optText("instrument_id", 80, g.InstrumentID)
	g.Station = b.optText("station", 80, g.Station)
	g.Channel = b.optText("channel", 80, g.Channel)
	if v := b.number("lon", -180, 180, isNew); v != nil {
		g.Lon = *v
	}
	if v := b.number("lat", -90, 90, isNew); v != nil {
		g.Lat = *v
	}
	g.ElevationM = b.optNumber("elevation_m", -500, 9000, g.ElevationM)
	g.Active = b.boolean("active", g.Active)
	if isNew {
		g.ID = newID("rg")
		g.Name = nameOf("rain_gauge", g.ID)
	}
	return g
}

func detectorInput(t tx, b obj, cur *Detector) Detector {
	isNew := cur == nil
	d := Detector{Active: true}
	if cur != nil {
		d = *cur
	}
	if v := b.text("river_id", 80, isNew); v != nil {
		d.RiverID = *v
	}
	river := getRiver(t, d.RiverID)
	if v := b.text("display_name", 80, isNew); v != nil {
		if *v == "" {
			bad("display_name is required")
		}
		d.DisplayName = *v
	}
	if v := b.number("distance_km", 0, 150, isNew); v != nil {
		d.DistanceKm = *v
	}
	if v := b.oneOf("kind", detectorKinds, isNew); v != nil {
		d.Kind = *v
	}
	moved := isNew || d.DistanceKm != cur.DistanceKm || d.RiverID != cur.RiverID
	d.Lon, d.Lat = placed(b, river, d.DistanceKm, moved, d.Lon, d.Lat)
	d.SiteID = b.optText("site_id", 200, d.SiteID)
	d.Station = b.optText("station", 200, d.Station)
	d.Channel = b.optText("channel", 200, d.Channel)
	d.Camera = b.optText("camera", 200, d.Camera)
	d.CCTVURL = b.url("cctv_url", d.CCTVURL)
	d.Active = b.boolean("active", d.Active)
	if isNew {
		d.ID = newID("fd")
		d.Name = nameOf("flow_detector", d.ID)
	}
	return d
}

func deref(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}

// nz keeps an empty list a list in JSON.
func nz[T any](xs []T) []T {
	if xs == nil {
		return []T{}
	}
	return xs
}
