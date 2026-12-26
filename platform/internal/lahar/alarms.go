package lahar

import (
	"fmt"
	"net/http"
	"slices"
	"sort"

	"github.com/openkaldera/kaldera/platform/internal/api"
	"github.com/openkaldera/kaldera/platform/internal/apierr"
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
			s := newSnapshot(t, c.Now)
			for i := range s.rivers {
				if v := c.Query("volcano"); v == "" || s.rivers[i].VolcanoID == v {
					out = append(out, s.alarm(&s.rivers[i]))
				}
			}
		})
		c.Reply(200, map[string]any{"alarms": out})
	})
	s.handle(mux, "GET /v1/alarms/{river}", pRead, func(c *call) {
		var out Alarm
		c.read(func(t tx) { out = newSnapshot(t, c.Now).alarm(getRiver(t, c.Path("river"))) })
		c.Reply(200, out)
	})
	s.handle(mux, "POST /v1/alarms/{river}/acknowledge", pAck, func(c *call) {
		note := *c.Object(false).Text("note", 500, true)
		var out Alarm
		c.write(func(t tx) {
			r := getRiver(t, c.Path("river"))
			a := newSnapshot(t, c.Now).alarm(r)
			if a.State == "normal" {
				api.Refuse(apierr.LaharNothingToAcknowledge, "the river is normal; there is nothing to acknowledge")
			}
			if a.Acknowledged != nil {
				api.Refuse(apierr.LaharNothingToAcknowledge, "already acknowledged by %s", a.Acknowledged.By)
			}
			var rec AlarmRecord
			t.Get(kAlarms, r.ID, &rec)
			rec.RiverID = r.ID
			rec.Ack = &Ack{Since: a.Since, By: c.Actor, At: c.Now, Note: note}
			t.Put(kAlarms, r.ID, &rec)
			out = newSnapshot(t, c.Now).alarm(r)
		})
		c.Audit("alarm acknowledged", out.Name, "state", out.State, "note", note)
		c.Reply(200, out)
	})
	s.handle(mux, "POST /v1/alarms/{river}/warnings", pWarn, func(c *call) {
		b := c.Object(false)
		id, title := *b.Text("broadcast_id", 200, true), *b.Text("title", 200, true)
		var out Alarm
		c.write(func(t tx) {
			r := getRiver(t, c.Path("river"))
			a := newSnapshot(t, c.Now).alarm(r)
			var rec AlarmRecord
			t.Get(kAlarms, r.ID, &rec)
			rec.RiverID = r.ID
			rec.Warnings = append(rec.Warnings, WarningRecord{BroadcastID: id, Title: title, At: c.Now, By: c.Actor, State: a.State})
			t.Put(kAlarms, r.ID, &rec)
			out = newSnapshot(t, c.Now).alarm(r)
		})
		c.Audit("warning recorded", out.Name, "broadcast_id", id)
		c.Reply(201, out)
	})
}

func (s *Service) laharRoutes(mux *http.ServeMux) {
	out := func(l Lahar) Lahar {
		l.Name = nameOf("lahar_event", l.ID)
		l.Season = seasonOf(l.StartedAt, s.seasonStart())
		return l
	}
	s.handle(mux, "GET /v1/lahars", pRead, func(c *call) {
		river, season := c.Query("river"), c.Query("season")
		list := []Lahar{}
		seasons := []string{seasonOf(c.Now, s.seasonStart())}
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
		c.Reply(200, map[string]any{"lahars": list, "seasons": seasons, "season_start_month": s.seasonStart()})
	})
	s.handle(mux, "GET /v1/lahars/{id}", pRead, func(c *call) {
		var l Lahar
		c.read(func(t tx) { l = getLahar(t, c.Path("id")) })
		c.Reply(200, out(l))
	})
	s.handle(mux, "POST /v1/lahars", pLahars, func(c *call) {
		b := c.Object(false)
		var l Lahar
		c.write(func(t tx) {
			l = c.laharInput(t, b, nil)
			linkFlow(t, &l, nil)
			t.Put(kLahars, l.ID, &l)
		})
		l = out(l)
		c.Audit("lahar recorded", l.Name)
		c.Reply(201, l)
	})
	s.handle(mux, "PATCH /v1/lahars/{id}", pLahars, func(c *call) {
		b := c.Object(false)
		var l Lahar
		c.write(func(t tx) {
			cur := getLahar(t, c.Path("id"))
			l = c.laharInput(t, b, &cur)
			linkFlow(t, &l, &cur)
			t.Put(kLahars, l.ID, &l)
		})
		l = out(l)
		c.Audit("lahar updated", l.Name)
		c.Reply(200, l)
	})
	s.handle(mux, "DELETE /v1/lahars/{id}", pLahars, func(c *call) {
		c.write(func(t tx) {
			cur := getLahar(t, c.Path("id"))
			if cur.FlowEventID != nil {
				var e FlowEvent
				if t.Get(kFlowEvents, *cur.FlowEventID, &e) && e.LaharID != nil && *e.LaharID == cur.ID {
					e.LaharID = nil
					t.Put(kFlowEvents, e.ID, &e)
				}
			}
			t.Del(kLahars, cur.ID)
		})
		c.Audit("lahar deleted", nameOf("lahar_event", c.Path("id")))
		c.Reply(204, nil)
	})
}

func getLahar(t tx, id string) Lahar {
	var l Lahar
	if !t.Get(kLahars, id, &l) {
		api.NotFound("lahar", id)
	}
	return l
}

// linkFlow points the detection a lahar was recorded from at it, and unlinks one it no longer names.
func linkFlow(t tx, l, prev *Lahar) {
	if prev != nil && prev.FlowEventID != nil && (l.FlowEventID == nil || *l.FlowEventID != *prev.FlowEventID) {
		var e FlowEvent
		if t.Get(kFlowEvents, *prev.FlowEventID, &e) {
			e.LaharID = nil
			t.Put(kFlowEvents, e.ID, &e)
		}
	}
	if l.FlowEventID != nil {
		e := getFlowEvent(t, *l.FlowEventID)
		e.LaharID = ptr(l.ID)
		t.Put(kFlowEvents, e.ID, &e)
	}
}

func (c *call) laharInput(t tx, b api.Object, cur *Lahar) Lahar {
	isNew := cur == nil
	l := Lahar{Warnings: []LaharWarning{}, Impact: Impact{Severity: "none", Kinds: []string{}}}
	if cur != nil {
		l = *cur
	}
	if v := b.Text("river_id", 80, isNew); v != nil {
		l.RiverID = *v
	}
	getRiver(t, l.RiverID)
	if v := c.PastTime(b, "started_at", isNew); v != nil {
		l.StartedAt = *v
	}
	if b.Has("ended_at") {
		l.EndedAt = c.PastTime(b, "ended_at", false)
	}
	if l.EndedAt != nil && l.EndedAt.Before(l.StartedAt) {
		api.BadField("ended_at", "ended_at must be after started_at")
	}
	l.FlowEventID = b.OptText("flow_event_id", 80, l.FlowEventID)
	if l.FlowEventID != nil {
		e := getFlowEvent(t, *l.FlowEventID)
		if e.RiverID != l.RiverID {
			api.BadField("flow_event_id", "the flow event is on another river")
		}
		if e.Status == "rejected" {
			api.BadField("flow_event_id", "the flow event was rejected as not a lahar")
		}
		if e.LaharID != nil && (isNew || *e.LaharID != cur.ID) {
			api.Refuse(apierr.LaharAlreadyReviewed, "the flow event is already recorded as a lahar")
		}
	}
	if b.Has("rain") {
		r := api.AsObject(b["rain"], "rain")
		l.Rain = LaharRain{EventMM: r.Number("event_mm", 0, 5000, false), PeakMMH: r.Number("peak_mm_h", 0, 500, false), Antecedent7d: r.Number("antecedent_7d_mm", 0, 5000, false)}
	}
	if b.Has("impact") {
		im := api.AsObject(b["impact"], "impact")
		kinds := im.IDs("kinds", 10)
		for _, k := range kinds {
			if !slices.Contains(impactKinds, k) {
				api.BadField("impact.kinds", "impact.kinds: unknown kind %s", k)
			}
		}
		l.Impact = Impact{Severity: *im.OneOf("severity", impactSeverities, true), Kinds: nz(kinds), Summary: deref(im.Text("summary", 1000, false))}
	}
	if b.Has("warnings") {
		arr, ok := b["warnings"].([]any)
		if !ok || len(arr) > 20 {
			api.BadField("warnings", "warnings must be a list of at most 20")
		}
		l.Warnings = []LaharWarning{}
		for i, x := range arr {
			o := api.AsObject(x, fmt.Sprintf("warnings[%d]", i))
			l.Warnings = append(l.Warnings, LaharWarning{At: *c.PastTime(o, "at", true), Summary: *o.Text("summary", 300, true), BroadcastID: o.OptText("broadcast_id", 200, nil)})
		}
	}
	if b.Has("detected_at") {
		l.DetectedAt = c.PastTime(b, "detected_at", false)
	}
	l.FurthestKm = b.OptNumber("furthest_km", 0, 150, l.FurthestKm)
	l.VolumeM3 = b.OptNumber("volume_m3", 0, 1e10, l.VolumeM3)
	l.Camera = b.OptText("camera", 200, l.Camera)
	if v := b.Text("notes", 2000, false); v != nil {
		l.Notes = *v
	}
	if isNew {
		l.ID = api.NewID("lh")
		l.CreatedBy = c.Actor
		l.CreatedAt = c.Now
	}
	l.UpdatedAt = c.Now
	return l
}
