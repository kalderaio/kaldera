package lahar

import (
	"net/http"
	"slices"
	"sort"
	"strings"

	"github.com/openkaldera/kaldera/platform/internal/api"
	"github.com/openkaldera/kaldera/platform/internal/apierr"
	"github.com/openkaldera/kaldera/platform/internal/docstore"
)

const (
	pRead     = "lahar.status.read"
	pSettings = "lahar.settings.update"
)

func getRiver(t tx, id string) *River {
	var r River
	if !t.Get(kRivers, id, &r) {
		api.NotFound("river", id)
	}
	return &r
}

func allRivers(t tx, volcano string) []River {
	var rs []River
	where := map[string]string{}
	if volcano != "" {
		where["volcano_id"] = volcano
	}
	t.List(kRivers, docstore.Query{Where: where}, &rs)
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
	t.List(kPoints, docstore.Query{Where: where}, &ps)
	sort.SliceStable(ps, func(i, j int) bool { return ps[i].DistanceKm < ps[j].DistanceKm })
	return ps
}

func allGauges(t tx) []Gauge {
	var gs []Gauge
	t.List(kGauges, docstore.Query{}, &gs)
	return gs
}

func allDetectors(t tx, river string) []Detector {
	var ds []Detector
	where := map[string]string{}
	if river != "" {
		where["river_id"] = river
	}
	t.List(kDetectors, docstore.Query{Where: where}, &ds)
	sort.SliceStable(ds, func(i, j int) bool { return ds[i].DistanceKm < ds[j].DistanceKm })
	return ds
}

func allFlowEvents(t tx, river string) []FlowEvent {
	var es []FlowEvent
	where := map[string]string{}
	if river != "" {
		where["river_id"] = river
	}
	t.List(kFlowEvents, docstore.Query{Where: where}, &es)
	return es
}

func allLahars(t tx, river string) []Lahar {
	var ls []Lahar
	where := map[string]string{}
	if river != "" {
		where["river_id"] = river
	}
	t.List(kLahars, docstore.Query{Where: where}, &ls)
	return ls
}

func (s *Service) configRoutes(mux *http.ServeMux) {
	s.handle(mux, "GET /v1/rivers", pRead, func(c *call) {
		var out []River
		c.read(func(t tx) { out = allRivers(t, c.Query("volcano")) })
		c.Reply(200, map[string]any{"rivers": nz(out)})
	})
	s.handle(mux, "GET /v1/rivers/{id}", pRead, func(c *call) {
		var out *River
		c.read(func(t tx) { out = getRiver(t, c.Path("id")) })
		c.Reply(200, out)
	})
	s.handle(mux, "POST /v1/rivers", pSettings, func(c *call) {
		b := c.Object(false)
		name := *b.Text("display_name", 80, true)
		volcano := *b.Text("volcano_id", 80, true)
		channel := coords(b, "channel", false)
		if channel == nil {
			api.Required("channel")
		}
		catchment := coords(b, "catchment", true)
		if catchment == nil {
			api.Required("catchment")
		}
		sector := ""
		if v := b.Text("sector", 8, false); v != nil {
			sector = *v
		}
		if sector == "" {
			sector = compass8(bearing(channel[0], channel[len(channel)-1]))
		}
		r := River{ID: api.NewID("rv"), VolcanoID: volcano, DisplayName: name, Sector: sector, Channel: channel, Catchment: catchment,
			Deposit: Deposit{Source: "estimate"}, Thresholds: DefaultThresholds(), Warning: WarningSetup{GroupIDs: []string{}, Area: name},
			CreatedAt: c.Now, UpdatedAt: c.Now}
		if b.Has("deposit") {
			r.Deposit = c.deposit(b)
		}
		r.Name = nameOf("lahar_river", r.ID)
		c.write(func(t tx) {
			uniqueRiver(t, r.VolcanoID, r.ID, name)
			t.Put(kRivers, r.ID, &r)
		})
		c.Audit("river created", r.Name, "display_name", name)
		c.Reply(201, r)
	})
	s.handle(mux, "PATCH /v1/rivers/{id}", pSettings, func(c *call) {
		b := c.Object(false)
		var r *River
		c.write(func(t tx) {
			r = getRiver(t, c.Path("id"))
			if v := b.Text("display_name", 80, false); v != nil {
				if *v == "" {
					api.Required("display_name")
				}
				uniqueRiver(t, r.VolcanoID, r.ID, *v)
				r.DisplayName = *v
			}
			if v := b.Text("sector", 8, false); v != nil {
				r.Sector = *v
			}
			if v := coords(b, "channel", false); v != nil {
				r.Channel = v
			}
			if v := coords(b, "catchment", true); v != nil {
				r.Catchment = v
			}
			if b.Has("deposit") {
				r.Deposit = c.deposit(b)
			}
			r.UpdatedAt = c.Now
			t.Put(kRivers, r.ID, r)
		})
		c.Audit("river updated", r.Name)
		c.Reply(200, r)
	})
	s.handle(mux, "PUT /v1/rivers/{id}/thresholds", pSettings, func(c *call) {
		th := validThresholds(c.Object(false))
		var r *River
		c.write(func(t tx) {
			r = getRiver(t, c.Path("id"))
			r.Thresholds = th
			r.UpdatedAt = c.Now
			t.Put(kRivers, r.ID, r)
		})
		c.Audit("thresholds set", r.Name, "thresholds", th)
		c.Reply(200, r)
	})
	s.handle(mux, "PUT /v1/rivers/{id}/warning", pSettings, func(c *call) {
		b := c.Object(false)
		w := WarningSetup{TemplateID: b.OptText("template_id", 200, nil), GroupIDs: b.IDs("group_ids", 20), Area: deref(b.Text("area", 300, false))}
		if w.GroupIDs == nil {
			w.GroupIDs = []string{}
		}
		var r *River
		c.write(func(t tx) {
			r = getRiver(t, c.Path("id"))
			r.Warning = w
			r.UpdatedAt = c.Now
			t.Put(kRivers, r.ID, r)
		})
		c.Audit("warning setup set", r.Name)
		c.Reply(200, r)
	})
	s.handle(mux, "DELETE /v1/rivers/{id}", pSettings, func(c *call) {
		var r *River
		c.write(func(t tx) {
			r = getRiver(t, c.Path("id"))
			if len(allLahars(t, r.ID)) > 0 || len(allFlowEvents(t, r.ID)) > 0 {
				api.Refuse(apierr.LaharHasHistory, "the river has recorded lahars or flow detections; they keep its history, so it cannot be deleted")
			}
			for _, p := range allPoints(t, r.ID) {
				t.Del(kPoints, p.ID)
			}
			for _, d := range allDetectors(t, r.ID) {
				t.Del(kDetectors, d.ID)
				t.dropReadings("detector:" + d.ID)
			}
			for _, g := range allGauges(t) {
				if i := slices.Index(g.RiverIDs, r.ID); i >= 0 {
					g.RiverIDs = slices.Delete(g.RiverIDs, i, i+1)
					t.Put(kGauges, g.ID, &g)
				}
			}
			t.Del(kAlarms, r.ID)
			t.Del(kRivers, r.ID)
		})
		c.Audit("river deleted", r.Name)
		c.Reply(204, nil)
	})

	s.handle(mux, "GET /v1/points", pRead, func(c *call) {
		var out []Point
		c.read(func(t tx) { out = allPoints(t, c.Query("river")) })
		c.Reply(200, map[string]any{"points": nz(out)})
	})
	s.handle(mux, "POST /v1/points", pSettings, func(c *call) {
		b := c.Object(false)
		var p Point
		c.write(func(t tx) {
			p = pointInput(t, b, nil)
			t.Put(kPoints, p.ID, &p)
		})
		c.Audit("point created", p.Name)
		c.Reply(201, p)
	})
	s.handle(mux, "PATCH /v1/points/{id}", pSettings, func(c *call) {
		b := c.Object(false)
		var p Point
		c.write(func(t tx) {
			var cur Point
			if !t.Get(kPoints, c.Path("id"), &cur) {
				api.NotFound("point", c.Path("id"))
			}
			p = pointInput(t, b, &cur)
			t.Put(kPoints, p.ID, &p)
		})
		c.Audit("point updated", p.Name)
		c.Reply(200, p)
	})
	s.handle(mux, "DELETE /v1/points/{id}", pSettings, func(c *call) {
		c.write(func(t tx) {
			var cur Point
			if !t.Get(kPoints, c.Path("id"), &cur) {
				api.NotFound("point", c.Path("id"))
			}
			t.Del(kPoints, cur.ID)
		})
		c.Audit("point deleted", nameOf("lahar_point", c.Path("id")))
		c.Reply(204, nil)
	})

	s.handle(mux, "GET /v1/gauges", pRead, func(c *call) {
		var out []Gauge
		c.read(func(t tx) { out = allGauges(t) })
		c.Reply(200, map[string]any{"gauges": nz(out)})
	})
	s.handle(mux, "POST /v1/gauges", pSettings, func(c *call) {
		b := c.Object(false)
		var g Gauge
		c.write(func(t tx) {
			g = gaugeInput(t, b, nil)
			t.Put(kGauges, g.ID, &g)
		})
		c.Audit("gauge created", g.Name)
		c.Reply(201, g)
	})
	s.handle(mux, "PATCH /v1/gauges/{id}", pSettings, func(c *call) {
		b := c.Object(false)
		var g Gauge
		c.write(func(t tx) {
			var cur Gauge
			if !t.Get(kGauges, c.Path("id"), &cur) {
				api.NotFound("gauge", c.Path("id"))
			}
			g = gaugeInput(t, b, &cur)
			t.Put(kGauges, g.ID, &g)
		})
		c.Audit("gauge updated", g.Name)
		c.Reply(200, g)
	})
	s.handle(mux, "DELETE /v1/gauges/{id}", pSettings, func(c *call) {
		c.write(func(t tx) {
			var cur Gauge
			if !t.Get(kGauges, c.Path("id"), &cur) {
				api.NotFound("gauge", c.Path("id"))
			}
			t.Del(kGauges, cur.ID)
			t.dropReadings("gauge:" + cur.ID)
		})
		c.Audit("gauge deleted", nameOf("rain_gauge", c.Path("id")))
		c.Reply(204, nil)
	})

	s.handle(mux, "GET /v1/detectors", pRead, func(c *call) {
		var out []Detector
		c.read(func(t tx) { out = allDetectors(t, c.Query("river")) })
		c.Reply(200, map[string]any{"detectors": nz(out)})
	})
	s.handle(mux, "POST /v1/detectors", pSettings, func(c *call) {
		b := c.Object(false)
		var d Detector
		c.write(func(t tx) {
			d = detectorInput(t, b, nil)
			t.Put(kDetectors, d.ID, &d)
		})
		c.Audit("detector created", d.Name)
		c.Reply(201, d)
	})
	s.handle(mux, "PATCH /v1/detectors/{id}", pSettings, func(c *call) {
		b := c.Object(false)
		var d Detector
		c.write(func(t tx) {
			var cur Detector
			if !t.Get(kDetectors, c.Path("id"), &cur) {
				api.NotFound("detector", c.Path("id"))
			}
			d = detectorInput(t, b, &cur)
			t.Put(kDetectors, d.ID, &d)
		})
		c.Audit("detector updated", d.Name)
		c.Reply(200, d)
	})
	s.handle(mux, "DELETE /v1/detectors/{id}", pSettings, func(c *call) {
		c.write(func(t tx) {
			var cur Detector
			if !t.Get(kDetectors, c.Path("id"), &cur) {
				api.NotFound("detector", c.Path("id"))
			}
			for _, e := range allFlowEvents(t, cur.RiverID) {
				for _, st := range e.Stations {
					if st.DetectorID == cur.ID {
						api.Refuse(apierr.LaharHasHistory, "the detector saw recorded flow events; set it inactive instead")
					}
				}
			}
			t.Del(kDetectors, cur.ID)
			t.dropReadings("detector:" + cur.ID)
		})
		c.Audit("detector deleted", nameOf("flow_detector", c.Path("id")))
		c.Reply(204, nil)
	})
}

func (c *call) deposit(b api.Object) Deposit {
	d := api.AsObject(b["deposit"], "deposit")
	return Deposit{VolumeM3: d.Number("volume_m3", 0, 1e10, false), Source: *d.OneOf("source", depositSources, true),
		AsOf: c.PastTime(d, "as_of", false), Note: deref(d.Text("note", 500, false))}
}

func uniqueRiver(t tx, volcano, id, name string) {
	for _, r := range allRivers(t, volcano) {
		if r.ID != id && strings.EqualFold(r.DisplayName, name) {
			api.Refuse(apierr.AlreadyExists, "a river named %s already exists at this volcano", name)
		}
	}
}

func validThresholds(b api.Object) Thresholds {
	pair := func(key string, hi float64) Pair {
		p := b.Sub(key)
		w, x := *p.Number("watch", 0, hi, true), *p.Number("warning", 0, hi, true)
		if w >= x {
			api.BadField(key, "%s: watch must be below warning", key)
		}
		return Pair{w, x}
	}
	var th Thresholds
	th.Rain1h = pair("rain_1h_mm", 500)
	th.Rain3h = pair("rain_3h_mm", 1000)
	th.Rain24h = pair("rain_24h_mm", 2000)
	th.Event = pair("event_total_mm", 2000)
	id := b.Sub("id_curve")
	curve := func(k string) Curve {
		if !id.Has(k) || id[k] == nil {
			api.Missing("id_curve."+k, "id_curve.%s is required", k)
		}
		c := api.AsObject(id[k], "id_curve."+k)
		return Curve{*c.Number("a", 0.1, 500, true), *c.Number("b", 0.01, 2, true)}
	}
	th.IDCurve.Watch, th.IDCurve.Warning = curve("watch"), curve("warning")
	if th.IDCurve.Watch.A >= th.IDCurve.Warning.A {
		api.BadField("id_curve", "id_curve: the watch curve must lie below the warning curve (smaller a)")
	}
	f := b.Sub("flow")
	th.Flow = FlowThreshold{Watch: *f.Number("watch", 0, 1e6, true), Detection: *f.Number("detection", 0, 1e6, true), MinDuration: *f.Number("min_duration_s", 0, 3600, true)}
	if th.Flow.Watch >= th.Flow.Detection {
		api.BadField("flow", "flow: watch must be below detection")
	}
	return th
}

// placed is where something along a river sits: given lon/lat, or on the channel at its distance.
func placed(b api.Object, river *River, km float64, moved bool, curLon, curLat float64) (float64, float64) {
	lon, lat := b.Number("lon", -180, 180, false), b.Number("lat", -90, 90, false)
	if lon != nil && lat != nil {
		return *lon, *lat
	}
	if moved {
		p := along(river.Channel, km)
		return p[0], p[1]
	}
	return curLon, curLat
}

func pointInput(t tx, b api.Object, cur *Point) Point {
	isNew := cur == nil
	p := Point{}
	if cur != nil {
		p = *cur
	}
	if v := b.Text("river_id", 80, isNew); v != nil {
		p.RiverID = *v
	}
	river := getRiver(t, p.RiverID)
	if v := b.Text("display_name", 80, isNew); v != nil {
		if *v == "" {
			api.Required("display_name")
		}
		p.DisplayName = *v
	}
	if v := b.Number("distance_km", 0, 150, isNew); v != nil {
		p.DistanceKm = *v
	}
	if v := b.OneOf("kind", pointKinds, isNew); v != nil {
		p.Kind = *v
	}
	moved := isNew || p.DistanceKm != cur.DistanceKm || p.RiverID != cur.RiverID
	p.Lon, p.Lat = placed(b, river, p.DistanceKm, moved, p.Lon, p.Lat)
	p.Population = b.OptNumber("population", 0, 1e7, p.Population)
	if v := b.Text("note", 500, false); v != nil {
		p.Note = *v
	}
	if isNew {
		p.ID = api.NewID("pt")
		p.Name = nameOf("lahar_point", p.ID)
	}
	return p
}

func gaugeInput(t tx, b api.Object, cur *Gauge) Gauge {
	isNew := cur == nil
	g := Gauge{Active: true, RiverIDs: []string{}}
	if cur != nil {
		g = *cur
	}
	if ids := b.IDs("river_ids", 50); ids != nil {
		for _, id := range ids {
			getRiver(t, id)
		}
		g.RiverIDs = ids
	}
	if v := b.Text("display_name", 80, isNew); v != nil {
		if *v == "" {
			api.Required("display_name")
		}
		g.DisplayName = *v
	}
	g.SiteID = b.OptText("site_id", 80, g.SiteID)
	g.InstrumentID = b.OptText("instrument_id", 80, g.InstrumentID)
	g.Station = b.OptText("station", 80, g.Station)
	g.Channel = b.OptText("channel", 80, g.Channel)
	if v := b.Number("lon", -180, 180, isNew); v != nil {
		g.Lon = *v
	}
	if v := b.Number("lat", -90, 90, isNew); v != nil {
		g.Lat = *v
	}
	g.ElevationM = b.OptNumber("elevation_m", -500, 9000, g.ElevationM)
	g.Active = b.Bool("active", g.Active)
	if isNew {
		g.ID = api.NewID("rg")
		g.Name = nameOf("rain_gauge", g.ID)
	}
	return g
}

func detectorInput(t tx, b api.Object, cur *Detector) Detector {
	isNew := cur == nil
	d := Detector{Active: true}
	if cur != nil {
		d = *cur
	}
	if v := b.Text("river_id", 80, isNew); v != nil {
		d.RiverID = *v
	}
	river := getRiver(t, d.RiverID)
	if v := b.Text("display_name", 80, isNew); v != nil {
		if *v == "" {
			api.Required("display_name")
		}
		d.DisplayName = *v
	}
	if v := b.Number("distance_km", 0, 150, isNew); v != nil {
		d.DistanceKm = *v
	}
	if v := b.OneOf("kind", detectorKinds, isNew); v != nil {
		d.Kind = *v
	}
	moved := isNew || d.DistanceKm != cur.DistanceKm || d.RiverID != cur.RiverID
	d.Lon, d.Lat = placed(b, river, d.DistanceKm, moved, d.Lon, d.Lat)
	d.SiteID = b.OptText("site_id", 200, d.SiteID)
	d.Station = b.OptText("station", 200, d.Station)
	d.Channel = b.OptText("channel", 200, d.Channel)
	d.Camera = b.OptText("camera", 200, d.Camera)
	d.CCTVURL = b.OptURL("cctv_url", d.CCTVURL)
	d.Active = b.Bool("active", d.Active)
	if isNew {
		d.ID = api.NewID("fd")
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
