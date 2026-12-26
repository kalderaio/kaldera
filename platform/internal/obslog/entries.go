package obslog

import (
	"math"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/api"
	"github.com/openkaldera/kaldera/platform/internal/apierr"
	"github.com/openkaldera/kaldera/platform/internal/docstore"
)

var (
	weathers      = []string{"clear", "partly_cloudy", "overcast", "fog", "drizzle", "rain", "heavy_rain", "storm"}
	visibilities  = []string{"good", "moderate", "poor", "nil"}
	summits       = []string{"clear", "partly_covered", "covered"}
	plumeColours  = []string{"white", "grey", "dark_grey", "black"}
	intensities   = []string{"thin", "moderate", "thick"}
	drifts        = append(slices.Clone(directions), "vertical")
	activityKinds = []string{"avalanche", "rockfall", "pyroclastic_flow"}
	glows         = []string{"none", "weak", "moderate", "strong"}
	soundKinds    = []string{"rumble", "booming", "explosion", "roar"}
)

func (s *Service) logRoutes(mux *http.ServeMux) {
	const (
		read  = "obslog.log.read"
		write = "obslog.log.write"
	)
	s.handle(mux, "GET /v1/shifts", read, func(c *call) {
		q := c.R.URL.Query()
		from, to := queryTime(q.Get("from"), "from"), queryTime(q.Get("to"), "to")
		limit := queryInt(q.Get("limit"), "limit", 100, 1, 500)
		where := map[string]string{}
		for _, k := range []string{"volcano", "post_id", "status"} {
			if v := q.Get(strings.TrimSuffix(k, "_id")); v != "" {
				where[k] = v
			}
		}
		out := []shiftOut{}
		c.read(func(t tx) {
			for _, sh := range shiftsWhere(t, where, 0) {
				if (from != nil && !sh.End.After(*from)) || (to != nil && !sh.Start.Before(*to)) {
					continue
				}
				out = append(out, shiftOut{Shift: sh})
				if len(out) == limit {
					break
				}
			}
		})
		c.Reply(200, map[string]any{"shifts": out})
	})
	s.handle(mux, "GET /v1/shifts/{id}", read, func(c *call) {
		c.read(func(t tx) {
			sh := mustShift(t, c.Path("id"))
			c.Reply(200, shiftOut{Shift: sh, Entries: shiftEntries(t, sh.ID)})
		})
	})
	s.handle(mux, "POST /v1/shifts/{id}/sign", write, func(c *call) {
		b := c.Object(true)
		comment, _ := b["comment"].(string)
		if utf8Len(comment) > 2000 {
			api.BadField("comment", "comment is limited to 2000 characters")
		}
		var sh *Shift
		c.write(func(t tx) {
			sh = mustShift(t, c.Path("id"))
			if sh.Status == "signed" {
				api.Refuse(apierr.ObslogShiftSigned, "the shift was signed by %s", sh.SignedBy)
			}
			if c.Now.Before(sh.Start) {
				api.Refuse(apierr.ObslogShiftNotStarted, "the shift has not started")
			}
			entries := entriesWhere(t, map[string]string{"shift_id": sh.ID}, "", 0)
			if len(entries) == 0 {
				api.Refuse(apierr.ObslogShiftEmpty, "a shift without entries cannot be signed")
			}
			for _, e := range entries {
				e.Signed = true
				t.Put(kEntries, e.ID, e)
			}
			at := c.Now
			sh.Status, sh.SignedBy, sh.SignedAt, sh.SignComment = "signed", c.Actor, &at, strings.TrimSpace(comment)
			t.Put(kShifts, sh.ID, sh)
		})
		c.Audit("sign shift", nameOf("observation_shift", sh.ID), "entries", sh.EntryCount)
		c.read(func(t tx) { c.Reply(200, shiftOut{Shift: sh, Entries: shiftEntries(t, sh.ID)}) })
	})
	s.handle(mux, "GET /v1/entries", read, func(c *call) {
		q := c.R.URL.Query()
		from, to := queryTime(q.Get("from"), "from"), queryTime(q.Get("to"), "to")
		limit := queryInt(q.Get("limit"), "limit", 200, 1, 1000)
		where := map[string]string{}
		for _, k := range []string{"volcano", "post_id", "shift_id"} {
			if v := q.Get(strings.TrimSuffix(k, "_id")); v != "" {
				where[k] = v
			}
		}
		before := ""
		if to != nil {
			before = docstore.Stamp(*to)
		}
		out := []entryOut{}
		c.read(func(t tx) {
			for _, e := range entriesWhere(t, where, before, 0) {
				if from != nil && e.ObservedAt.Before(*from) {
					break
				}
				out = append(out, entryOut(*e))
				if len(out) == limit {
					break
				}
			}
		})
		c.Reply(200, map[string]any{"entries": out})
	})
	s.handle(mux, "GET /v1/entries/{id}", read, func(c *call) {
		c.read(func(t tx) { c.Reply(200, entryOut(*mustEntry(t, c.Path("id")))) })
	})
	s.handle(mux, "POST /v1/entries", write, func(c *call) {
		b := c.Object(false)
		postID, _ := b["post_id"].(string)
		e := parseEntry(b, &Entry{}, c.Now)
		e.ID = api.NewID("obs")
		e.CreatedBy, e.CreatedAt, e.UpdatedBy, e.UpdatedAt = c.Actor, c.Now, c.Actor, c.Now
		zone := s.zones(c.Ctx())
		c.write(func(t tx) {
			p := mustPost(t, postID)
			if !p.Active {
				api.Refuse(apierr.ObslogPostInactive, "post %s is inactive", p.DisplayName)
			}
			e.PostID, e.Volcano = p.ID, p.Volcano
			loc, _ := zone(p.Volcano)
			c.attach(t, e, p, loc)
			t.Put(kEntries, e.ID, e)
		})
		c.Audit("create entry", nameOf("observation_entry", e.ID), "shift", e.ShiftID)
		c.Reply(201, entryOut(*e))
	})
	s.handle(mux, "PUT /v1/entries/{id}", write, func(c *call) {
		b := c.Object(false)
		var e *Entry
		zone := s.zones(c.Ctx())
		c.write(func(t tx) {
			old := mustEntry(t, c.Path("id"))
			if old.Signed {
				api.Refuse(apierr.ObslogShiftSigned, "the entry's shift was signed: it can no longer change")
			}
			e = parseEntry(b, old, c.Now)
			e.UpdatedBy, e.UpdatedAt = c.Actor, c.Now
			p := mustPost(t, old.PostID)
			loc, _ := zone(p.Volcano)
			if next := shiftAt(p, e.ObservedAt, loc, getSettings(t)); next.ID != old.ShiftID {
				c.detach(t, old)
				c.attach(t, e, p, loc)
			} else {
				c.observer(t, old.ShiftID)
			}
			t.Put(kEntries, e.ID, e)
		})
		c.Audit("update entry", nameOf("observation_entry", e.ID))
		c.Reply(200, entryOut(*e))
	})
	s.handle(mux, "DELETE /v1/entries/{id}", write, func(c *call) {
		id := c.Path("id")
		c.write(func(t tx) {
			e := mustEntry(t, id)
			if e.Signed {
				api.Refuse(apierr.ObslogShiftSigned, "the entry's shift was signed: it is kept")
			}
			t.Del(kEntries, id)
			c.detach(t, e)
		})
		c.Audit("delete entry", nameOf("observation_entry", id))
		c.Reply(204, nil)
	})
}

func mustShift(t tx, id string) *Shift {
	sh, ok := getShift(t, id)
	if !ok {
		api.NotFound("shift", id)
	}
	return sh
}

func mustEntry(t tx, id string) *Entry {
	e, ok := getEntry(t, id)
	if !ok {
		api.NotFound("entry", id)
	}
	return e
}

func shiftEntries(t tx, shiftID string) []entryOut {
	es := entriesWhere(t, map[string]string{"shift_id": shiftID}, "", 0)
	out := make([]entryOut, 0, len(es))
	for i := len(es) - 1; i >= 0; i-- {
		out = append(out, entryOut(*es[i]))
	}
	return out
}

// attach puts an entry in the shift that holds its time, opening the shift when it is the first entry.
func (c *call) attach(t tx, e *Entry, p *Post, loc *time.Location) {
	sh := shiftAt(p, e.ObservedAt, loc, getSettings(t))
	if stored, ok := getShift(t, sh.ID); ok {
		sh = stored
	} else {
		sh.OpenedAt = c.Now
	}
	if sh.Status == "signed" {
		api.Refuse(apierr.ObslogShiftSigned, "the shift %s was signed by %s: entries for its hours can no longer be added", sh.ID, sh.SignedBy)
	}
	sh.EntryCount++
	if !slices.Contains(sh.Observers, c.Actor) {
		sh.Observers = append(sh.Observers, c.Actor)
	}
	e.ShiftID = sh.ID
	t.Put(kShifts, sh.ID, sh)
}

// detach takes an entry out of its shift; an open shift left without entries is removed.
func (c *call) detach(t tx, e *Entry) {
	sh, ok := getShift(t, e.ShiftID)
	if !ok || sh.Status == "signed" {
		return
	}
	sh.EntryCount--
	if sh.EntryCount <= 0 {
		t.Del(kShifts, sh.ID)
		return
	}
	t.Put(kShifts, sh.ID, sh)
}

func (c *call) observer(t tx, shiftID string) {
	sh, ok := getShift(t, shiftID)
	if ok && !slices.Contains(sh.Observers, c.Actor) {
		sh.Observers = append(sh.Observers, c.Actor)
		t.Put(kShifts, sh.ID, sh)
	}
}

func parseEntry(b map[string]any, base *Entry, now time.Time) *Entry {
	e := *base
	if v, ok := b["observed_at"].(string); ok {
		at, err := time.Parse(time.RFC3339, v)
		if err != nil {
			api.BadField("observed_at", "observed_at must be a date-time")
		}
		e.ObservedAt = at.UTC()
	}
	if e.ObservedAt.IsZero() {
		api.Required("observed_at")
	}
	if e.ObservedAt.After(now.Add(5 * time.Minute)) {
		api.BadField("observed_at", "observed_at is in the future")
	}
	e.Weather = pick(b, "weather", weathers, e.Weather)
	e.Visibility = pick(b, "visibility", visibilities, e.Visibility)
	e.Summit = pick(b, "summit", summits, e.Summit)
	if e.Weather == "" || e.Visibility == "" || e.Summit == "" {
		api.Bad("weather, visibility and summit are required")
	}
	optNumber(b, "visibility_km", &e.VisibilityKm)
	if e.VisibilityKm != nil && (*e.VisibilityKm < 0 || *e.VisibilityKm > 100) {
		api.BadField("visibility_km", "visibility_km must be between 0 and 100")
	}
	if v, ok := b["plume"]; ok {
		m, isObj := v.(map[string]any)
		if !isObj {
			api.BadField("plume", "plume must be an object")
		}
		e.Plume = parsePlume(m)
	}
	if v, ok := b["activity"]; ok {
		e.Activity = parseActivity(v)
	}
	if e.Activity == nil {
		e.Activity = []Activity{}
	}
	e.Incandescence = pick(b, "incandescence", glows, e.Incandescence)
	if e.Incandescence == "" {
		e.Incandescence = "none"
	}
	if v, ok := b["sounds"]; ok {
		list, isList := v.([]any)
		if !isList {
			api.BadField("sounds", "sounds must be a list")
		}
		e.Sounds = []string{}
		for _, x := range list {
			s, _ := x.(string)
			if !slices.Contains(soundKinds, s) {
				api.BadField("sounds", "sounds must be among %s", strings.Join(soundKinds, ", "))
			}
			if !slices.Contains(e.Sounds, s) {
				e.Sounds = append(e.Sounds, s)
			}
		}
	}
	if e.Sounds == nil {
		e.Sounds = []string{}
	}
	optString(b, "notes", &e.Notes, nil)
	if v, ok := b["frames"]; ok {
		e.Frames = parseFrames(v)
	}
	if e.Frames == nil {
		e.Frames = []Frame{}
	}
	return &e
}

func parsePlume(m map[string]any) Plume {
	var p Plume
	optBool(m, "observed", &p.Observed)
	if !p.Observed {
		return Plume{}
	}
	p.Colour = pick(m, "colour", plumeColours, "")
	if p.Colour == "" {
		api.Missing("plume.colour", "plume.colour is required when a plume is observed")
	}
	p.Intensity = pick(m, "intensity", intensities, "")
	p.Drift = pick(m, "drift", drifts, "")
	if v, ok := m["height_m"]; ok && v != nil {
		f, isNum := v.(float64)
		if !isNum || math.IsNaN(f) || f < 0 || f > 20000 {
			api.BadField("plume.height_m", "plume.height_m (above the summit) must be between 0 and 20000 m, or null")
		}
		p.HeightM = &f
	}
	return p
}

func parseActivity(v any) []Activity {
	list, isList := v.([]any)
	if !isList || len(list) > 30 {
		api.BadField("activity", "activity must be a list of at most 30 items")
	}
	out := []Activity{}
	for _, x := range list {
		m, isObj := x.(map[string]any)
		if !isObj {
			api.BadField("activity", "each activity must be an object")
		}
		a := Activity{Kind: pick(m, "kind", activityKinds, ""), Direction: pick(m, "direction", directions, ""), Count: 1}
		if a.Kind == "" || a.Direction == "" {
			api.BadField("activity", "each activity needs kind and direction")
		}
		if c, ok := m["count"]; ok {
			f, isNum := c.(float64)
			if !isNum || f < 1 || f > 500 || f != math.Trunc(f) {
				api.BadField("activity", "activity count must be a whole number from 1 to 500")
			}
			a.Count = int(f)
		}
		if r, ok := m["runout_m"]; ok && r != nil {
			f, isNum := r.(float64)
			if !isNum || f < 0 || f > 20000 {
				api.BadField("activity", "activity runout_m must be between 0 and 20000 m, or null")
			}
			a.RunoutM = &f
		}
		optString(m, "place", &a.Place, nil)
		if utf8Len(a.Place) > 80 {
			api.BadField("activity", "activity place is limited to 80 characters")
		}
		out = append(out, a)
	}
	return out
}

func parseFrames(v any) []Frame {
	frames, isList := v.([]any)
	if !isList || len(frames) > 6 {
		api.BadField("frames", "frames must be a list of at most 6 camera frames")
	}
	out := []Frame{}
	for _, x := range frames {
		m, _ := x.(map[string]any)
		sid, ok1 := m["sid"].(string)
		sha, ok2 := m["sha256"].(string)
		start, ok3 := m["start"].(string)
		if !ok1 || !ok2 || !ok3 || sid == "" || sha == "" {
			api.BadField("frames", "each frame needs sid, sha256 and start")
		}
		station, _ := m["station"].(string)
		out = append(out, Frame{SID: sid, SHA256: sha, Start: start, Station: station})
	}
	return out
}
