package lahar

import (
	"net/http"
	"slices"
	"sort"
)

const (
	pAck    = "lahar.alarms.acknowledge"
	pWarn   = "lahar.warnings.record"
	pLahars = "lahar.lahars.update"
)

func (s *Service) alarmRoutes(mux *http.ServeMux) {
	s.handle(mux, "GET /v1/alarms", pRead, func(c *call) {
		out := []Alarm{}
		c.read(func(t tx) {
			s := newSnapshot(t, c.now)
			for i := range s.rivers {
				if v := c.query("volcano"); v == "" || s.rivers[i].VolcanoID == v {
					out = append(out, s.alarm(&s.rivers[i]))
				}
			}
		})
		c.reply(200, map[string]any{"alarms": out})
	})
	s.handle(mux, "GET /v1/alarms/{river}", pRead, func(c *call) {
		var out Alarm
		c.read(func(t tx) { out = newSnapshot(t, c.now).alarm(getRiver(t, c.path("river"))) })
		c.reply(200, out)
	})
	s.handle(mux, "POST /v1/alarms/{river}/acknowledge", pAck, func(c *call) {
		note := *c.body(false).text("note", 500, true)
		var out Alarm
		c.write(func(t tx) {
			r := getRiver(t, c.path("river"))
			a := newSnapshot(t, c.now).alarm(r)
			if a.State == "normal" {
				conflict("the river is normal; there is nothing to acknowledge")
			}
			if a.Acknowledged != nil {
				conflict("already acknowledged by %s", a.Acknowledged.By)
			}
			var rec AlarmRecord
			t.get(kAlarms, r.ID, &rec)
			rec.RiverID = r.ID
			rec.Ack = &Ack{Since: a.Since, By: c.actor, At: c.now, Note: note}
			t.put(kAlarms, r.ID, &rec)
			out = newSnapshot(t, c.now).alarm(r)
		})
		c.audit("alarm acknowledged", out.Name, "state", out.State, "note", note)
		c.reply(200, out)
	})
	s.handle(mux, "POST /v1/alarms/{river}/warnings", pWarn, func(c *call) {
		b := c.body(false)
		id, title := *b.text("broadcast_id", 200, true), *b.text("title", 200, true)
		var out Alarm
		c.write(func(t tx) {
			r := getRiver(t, c.path("river"))
			a := newSnapshot(t, c.now).alarm(r)
			var rec AlarmRecord
			t.get(kAlarms, r.ID, &rec)
			rec.RiverID = r.ID
			rec.Warnings = append(rec.Warnings, WarningRecord{BroadcastID: id, Title: title, At: c.now, By: c.actor, State: a.State})
			t.put(kAlarms, r.ID, &rec)
			out = newSnapshot(t, c.now).alarm(r)
		})
		c.audit("warning recorded", out.Name, "broadcast_id", id)
		c.reply(201, out)
	})
}

func (s *Service) laharRoutes(mux *http.ServeMux) {
	out := func(l Lahar) Lahar {
		l.Name = nameOf("lahar_event", l.ID)
		l.Season = seasonOf(l.StartedAt, s.seasonStart())
		return l
	}
	s.handle(mux, "GET /v1/lahars", pRead, func(c *call) {
		river, season := c.query("river"), c.query("season")
		list := []Lahar{}
		seasons := []string{seasonOf(c.now, s.seasonStart())}
		c.read(func(t tx) {
			for _, l := range allLahars(t, "") {
				l = out(l)
				if !slices.Contains(seasons, l.Season) {
					seasons = append(seasons, l.Season)
				}
				if (river == "" || l.RiverID == river) && (season == "" || l.Season == season) {
					list = append(list, l)
				}
			}
		})
		sort.Sort(sort.Reverse(sort.StringSlice(seasons)))
		c.reply(200, map[string]any{"lahars": list, "seasons": seasons, "season_start_month": s.seasonStart()})
	})
	s.handle(mux, "GET /v1/lahars/{id}", pRead, func(c *call) {
		var l Lahar
		c.read(func(t tx) { l = getLahar(t, c.path("id")) })
		c.reply(200, out(l))
	})
	s.handle(mux, "POST /v1/lahars", pLahars, func(c *call) {
		b := c.body(false)
		var l Lahar
		c.write(func(t tx) {
			l = c.laharInput(t, b, nil)
			linkFlow(t, &l, nil)
			t.put(kLahars, l.ID, &l)
		})
		l = out(l)
		c.audit("lahar recorded", l.Name)
		c.reply(201, l)
	})
	s.handle(mux, "PATCH /v1/lahars/{id}", pLahars, func(c *call) {
		b := c.body(false)
		var l Lahar
		c.write(func(t tx) {
			cur := getLahar(t, c.path("id"))
			l = c.laharInput(t, b, &cur)
			linkFlow(t, &l, &cur)
			t.put(kLahars, l.ID, &l)
		})
		l = out(l)
		c.audit("lahar updated", l.Name)
		c.reply(200, l)
	})
	s.handle(mux, "DELETE /v1/lahars/{id}", pLahars, func(c *call) {
		c.write(func(t tx) {
			cur := getLahar(t, c.path("id"))
			if cur.FlowEventID != nil {
				var e FlowEvent
				if t.get(kFlowEvents, *cur.FlowEventID, &e) && e.LaharID != nil && *e.LaharID == cur.ID {
					e.LaharID = nil
					t.put(kFlowEvents, e.ID, &e)
				}
			}
			t.del(kLahars, cur.ID)
		})
		c.audit("lahar deleted", nameOf("lahar_event", c.path("id")))
		c.reply(204, nil)
	})
}

func getLahar(t tx, id string) Lahar {
	var l Lahar
	if !t.get(kLahars, id, &l) {
		notFound("lahar", id)
	}
	return l
}

// linkFlow points the detection a lahar was recorded from at it, and unlinks one it no longer names.
func linkFlow(t tx, l, prev *Lahar) {
	if prev != nil && prev.FlowEventID != nil && (l.FlowEventID == nil || *l.FlowEventID != *prev.FlowEventID) {
		var e FlowEvent
		if t.get(kFlowEvents, *prev.FlowEventID, &e) {
			e.LaharID = nil
			t.put(kFlowEvents, e.ID, &e)
		}
	}
	if l.FlowEventID != nil {
		e := getFlowEvent(t, *l.FlowEventID)
		e.LaharID = ptr(l.ID)
		t.put(kFlowEvents, e.ID, &e)
	}
}

func (c *call) laharInput(t tx, b obj, cur *Lahar) Lahar {
	isNew := cur == nil
	l := Lahar{Warnings: []LaharWarning{}, Impact: Impact{Severity: "none", Kinds: []string{}}}
	if cur != nil {
		l = *cur
	}
	if v := b.text("river_id", 80, isNew); v != nil {
		l.RiverID = *v
	}
	getRiver(t, l.RiverID)
	if v := c.time(b, "started_at", isNew); v != nil {
		l.StartedAt = *v
	}
	if b.has("ended_at") {
		l.EndedAt = c.time(b, "ended_at", false)
	}
	if l.EndedAt != nil && l.EndedAt.Before(l.StartedAt) {
		bad("ended_at must be after started_at")
	}
	l.FlowEventID = b.optText("flow_event_id", 80, l.FlowEventID)
	if l.FlowEventID != nil {
		e := getFlowEvent(t, *l.FlowEventID)
		if e.RiverID != l.RiverID {
			bad("the flow event is on another river")
		}
		if e.Status == "rejected" {
			bad("the flow event was rejected as not a lahar")
		}
		if e.LaharID != nil && (isNew || *e.LaharID != cur.ID) {
			conflict("the flow event is already recorded as a lahar")
		}
	}
	if b.has("rain") {
		r := asObj(b["rain"], "rain")
		l.Rain = LaharRain{EventMM: r.number("event_mm", 0, 5000, false), PeakMMH: r.number("peak_mm_h", 0, 500, false), Antecedent7d: r.number("antecedent_7d_mm", 0, 5000, false)}
	}
	if b.has("impact") {
		im := asObj(b["impact"], "impact")
		kinds := im.strings("kinds", 10)
		for _, k := range kinds {
			if !slices.Contains(impactKinds, k) {
				bad("impact.kinds: unknown kind %s", k)
			}
		}
		l.Impact = Impact{Severity: *im.oneOf("severity", impactSeverities, true), Kinds: nz(kinds), Summary: deref(im.text("summary", 1000, false))}
	}
	if b.has("warnings") {
		arr, ok := b["warnings"].([]any)
		if !ok || len(arr) > 20 {
			bad("warnings must be a list of at most 20")
		}
		l.Warnings = []LaharWarning{}
		for _, x := range arr {
			o := asObj(x, "a warning")
			l.Warnings = append(l.Warnings, LaharWarning{At: *c.time(o, "at", true), Summary: *o.text("summary", 300, true), BroadcastID: o.optText("broadcast_id", 200, nil)})
		}
	}
	if b.has("detected_at") {
		l.DetectedAt = c.time(b, "detected_at", false)
	}
	l.FurthestKm = b.optNumber("furthest_km", 0, 150, l.FurthestKm)
	l.VolumeM3 = b.optNumber("volume_m3", 0, 1e10, l.VolumeM3)
	l.Camera = b.optText("camera", 200, l.Camera)
	if v := b.text("notes", 2000, false); v != nil {
		l.Notes = *v
	}
	if isNew {
		l.ID = newID("lh")
		l.CreatedBy = c.actor
		l.CreatedAt = c.now
	}
	l.UpdatedAt = c.now
	return l
}
