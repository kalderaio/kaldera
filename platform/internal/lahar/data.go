package lahar

import (
	"math"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/api"
	"github.com/openkaldera/kaldera/platform/internal/apierr"
)

const (
	pReview   = "lahar.detections.review"
	pReadings = "lahar.readings.write"
)

// window is the [from, to) asked for, at most maxDays long, by default the last defHours; to is never after now.
func (c *call) window(defHours, maxDays int) (time.Time, time.Time) {
	to := c.Now
	if v := c.Query("to"); v != "" {
		t, err := time.Parse(time.RFC3339Nano, v)
		if err != nil {
			api.Bad("from and to must be RFC 3339 times, from before to")
		}
		to = t.UTC()
	}
	from := to.Add(-time.Duration(defHours) * time.Hour)
	if v := c.Query("from"); v != "" {
		t, err := time.Parse(time.RFC3339Nano, v)
		if err != nil {
			api.Bad("from and to must be RFC 3339 times, from before to")
		}
		from = t.UTC()
	}
	if !from.Before(to) {
		api.Bad("from and to must be RFC 3339 times, from before to")
	}
	if to.Sub(from) > time.Duration(maxDays)*24*time.Hour {
		api.BadField("to", "the window may be at most %d days", maxDays)
	}
	if to.After(c.Now) {
		to = c.Now
	}
	return from, to
}

// rainOf is the rain of the gauge or river asked for over [from, to) at the rain step.
func (c *call) rainOf(t tx, from, to time.Time) series {
	gauge, river := c.Query("gauge"), c.Query("river")
	if (gauge == "") == (river == "") {
		api.Bad("give either gauge or river")
	}
	if gauge != "" {
		var g Gauge
		if !t.Get(kGauges, gauge, &g) {
			api.NotFound("gauge", gauge)
		}
		return rainSeries(t, "gauge:"+g.ID, from, to, rainStep)
	}
	r := getRiver(t, river)
	s := newSnapshot(t, c.Now)
	var list []series
	for _, g := range s.riverGauges(r) {
		list = append(list, rainSeries(t, "gauge:"+g.ID, from, to, rainStep))
	}
	out := meanSeries(list, int(to.Sub(from)/rainStep))
	for i, v := range out {
		if !isMissing(v) {
			out[i] = round1(v)
		}
	}
	return out
}

func (s *Service) dataRoutes(mux *http.ServeMux) {
	s.handle(mux, "GET /v1/overview", pRead, func(c *call) {
		var o Overview
		c.read(func(t tx) { o = newSnapshot(t, c.Now).overview(c.Query("volcano")) })
		c.Reply(200, o)
	})
	s.handle(mux, "GET /v1/rain/series", pRead, func(c *call) {
		from, to := c.window(24, 31)
		step := 600
		if v := c.Query("step"); v != "" {
			step, _ = strconv.Atoi(v)
		}
		if step != 600 && step != 3600 {
			api.BadField("step", "step must be 600 or 3600")
		}
		from, to = gridStart(from, rainStep), gridStart(to, rainStep)
		var raw series
		c.read(func(t tx) { raw = c.rainOf(t, from, to) })
		values := resample(raw, step/600, false)
		c.Reply(200, map[string]any{"from": from, "to": from.Add(time.Duration(len(values)*step) * time.Second), "step_s": step,
			"values": nullable(values, round1), "gaps": gapsOf(raw, from, rainStep), "completeness": completeness(raw)})
	})
	s.handle(mux, "GET /v1/rain/history", pRead, func(c *call) {
		days := 30
		if v := c.Query("days"); v != "" {
			n, err := strconv.Atoi(v)
			if err != nil {
				n = -1
			}
			days = n
		}
		if days < 1 || days > 90 {
			api.BadField("days", "days must be a whole number from 1 to 90")
		}
		end := gridStart(c.Now, rainStep)
		start := end.Add(-time.Duration(days) * 24 * time.Hour).Truncate(24 * time.Hour)
		var raw series
		c.read(func(t tx) { raw = c.rainOf(t, start, end) })
		daily := resample(raw, int(24*time.Hour/rainStep), false)
		eff := effectiveAntecedent(daily)
		out := make([]map[string]any, len(daily))
		for i, v := range daily {
			var mm *float64
			if !isMissing(v) {
				mm = ptr(round1(v))
			}
			out[i] = map[string]any{"day": start.Add(time.Duration(i) * 24 * time.Hour).Format("2006-01-02"), "mm": mm, "effective_mm": eff[i]}
		}
		c.Reply(200, map[string]any{"days": out, "events": rainEvents(raw, start, rainStep, 10)})
	})
	s.handle(mux, "GET /v1/flow/series", pRead, func(c *call) {
		id := c.Query("detector")
		if id == "" {
			api.Required("detector")
		}
		from, to := c.window(6, 7)
		var step time.Duration
		switch span := to.Sub(from); {
		case span <= 12*time.Hour:
			step = time.Minute
		case span <= 48*time.Hour:
			step = 5 * time.Minute
		default:
			step = 15 * time.Minute
		}
		from = gridStart(from, step)
		var d Detector
		var values series
		c.read(func(t tx) {
			if !t.Get(kDetectors, id, &d) {
				api.NotFound("detector", id)
			}
			end := gridStart(to, step)
			if end.Before(to) {
				end = end.Add(step)
			}
			values = ampSeries(t, "detector:"+d.ID, from, end, step)
		})
		c.Reply(200, map[string]any{"detector_id": d.ID, "from": from, "to": from.Add(time.Duration(len(values)) * step), "step_s": int(step.Seconds()),
			"unit": d.unit(), "values": nullable(values, math.Round), "gaps": gapsOf(values, from, step)})
	})
	s.handle(mux, "GET /v1/flow-events", pRead, func(c *call) {
		st := c.Query("status")
		if st != "" && st != "pending" && st != "confirmed" && st != "rejected" {
			api.BadField("status", "status must be pending, confirmed or rejected")
		}
		out := []FlowEvent{}
		c.read(func(t tx) {
			s := newSnapshot(t, c.Now)
			for _, e := range allFlowEvents(t, c.Query("river")) {
				if st == "" || e.Status == st {
					out = append(out, s.flowEvent(e))
				}
			}
		})
		c.Reply(200, map[string]any{"events": out})
	})
	s.handle(mux, "GET /v1/flow-events/{id}", pRead, func(c *call) {
		var out FlowEvent
		c.read(func(t tx) { out = newSnapshot(t, c.Now).flowEvent(getFlowEvent(t, c.Path("id"))) })
		c.Reply(200, out)
	})
	review := func(status string) func(c *call) {
		return func(c *call) {
			b := c.Object(true)
			note := deref(b.Text("note", 500, status == "rejected"))
			var out FlowEvent
			c.write(func(t tx) {
				e := getFlowEvent(t, c.Path("id"))
				if e.Status != "pending" {
					api.Refuse(apierr.LaharAlreadyReviewed, "the detection was already %s", e.Status)
				}
				e.Status = status
				e.Review = &Review{By: c.Actor, At: c.Now, Note: note}
				t.Put(kFlowEvents, e.ID, &e)
				out = newSnapshot(t, c.Now).flowEvent(e)
			})
			c.Audit("detection "+status, out.Name, "note", note)
			c.Reply(200, out)
		}
	}
	s.handle(mux, "POST /v1/flow-events/{id}/confirm", pReview, review("confirmed"))
	s.handle(mux, "POST /v1/flow-events/{id}/reject", pReview, review("rejected"))

	s.handle(mux, "POST /v1/readings", pReadings, func(c *call) {
		b := c.Object(false)
		arr, ok := b["readings"].([]any)
		if !ok || len(arr) == 0 || len(arr) > 10000 {
			api.BadField("readings", "readings must be a list of 1 to 10000 readings")
		}
		bySource := map[string][]reading{}
		for i, x := range arr {
			o := api.AsObject(x, "readings["+strconv.Itoa(i)+"]")
			g, d := o.Text("gauge_id", 80, false), o.Text("detector_id", 80, false)
			if (g == nil) == (d == nil) {
				api.BadField("readings", "readings[%d]: give either gauge_id or detector_id", i)
			}
			at := c.PastTime(o, "at", true)
			if at.Before(c.Now.Add(-400 * 24 * time.Hour)) {
				api.BadField("readings", "readings[%d]: at is more than 400 days ago", i)
			}
			if g != nil {
				bySource["gauge:"+*g] = append(bySource["gauge:"+*g], reading{*at, *o.Number("value", 0, 500, true)})
			} else {
				bySource["detector:"+*d] = append(bySource["detector:"+*d], reading{*at, *o.Number("value", -1e9, 1e9, true)})
			}
		}
		c.write(func(t tx) {
			for src, rs := range bySource {
				if !sourceExists(t, src) {
					api.BadField("readings", "unknown %s", src)
				}
				t.addReadings(src, rs)
			}
		})
		c.Reply(202, map[string]any{"accepted": len(arr)})
	})
}

func sourceExists(t tx, src string) bool {
	if id, ok := strings.CutPrefix(src, "gauge:"); ok {
		var g Gauge
		return t.Get(kGauges, id, &g)
	}
	id, _ := strings.CutPrefix(src, "detector:")
	var d Detector
	return t.Get(kDetectors, id, &d)
}

func getFlowEvent(t tx, id string) FlowEvent {
	var e FlowEvent
	if !t.Get(kFlowEvents, id, &e) {
		api.NotFound("flow event", id)
	}
	return e
}
