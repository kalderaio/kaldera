package aviation

import (
	"math"
	"net/http"
	"regexp"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/api"
	"github.com/openkaldera/kaldera/platform/internal/docstore"
)

var (
	obsSources     = []string{"visual", "camera", "pilot", "satellite", "radar", "other"}
	obsColours     = []string{"white", "grey", "dark", "unknown"}
	obsDirections  = append(slices.Clone(directions), "vertical", "unknown")
	recipientKinds = []string{"vaac", "acc", "mwo", "ais", "airline", "airport", "other"}
	priorities     = []string{"routine", "advisory", "warning", "emergency"}
	emailRe        = regexp.MustCompile(`^[^\s@]+@[^\s@]+\.[^\s@]+$`)
	aftnAddressRe  = regexp.MustCompile(`^[A-Z]{8}$`)
)

func (s *Service) observationRoutes(mux *http.ServeMux) {
	const (
		list   = "aviation.observations.list"
		update = "aviation.observations.update"
	)
	s.handle(mux, "GET /v1/observations", list, func(c *call) {
		q := c.R.URL.Query()
		volcano := q.Get("volcano")
		from, to := queryTime(q.Get("from"), "from"), queryTime(q.Get("to"), "to")
		c.read(func(t tx) {
			where := map[string]string{}
			if volcano != "" {
				where["volcano"] = volcano
			}
			var all []*Observation
			t.List(kObservations, docstore.Query{Where: where}, &all)
			out := []observationOut{}
			for _, o := range all {
				if (from != nil && o.ObservedAt.Before(*from)) || (to != nil && !o.ObservedAt.Before(*to)) {
					continue
				}
				out = append(out, observationOut(*o))
			}
			c.Reply(200, map[string]any{"observations": out})
		})
	})
	s.handle(mux, "GET /v1/observations/{id}", list, func(c *call) {
		c.read(func(t tx) { c.Reply(200, observationOut(*mustObservation(t, c.Path("id")))) })
	})
	s.handle(mux, "POST /v1/observations", update, func(c *call) {
		o := parseObservation(c.Object(false), c.Now)
		o.ID, o.CreatedBy, o.CreatedAt, o.UpdatedAt = api.NewID("obs"), c.Actor, c.Now, c.Now
		c.write(func(t tx) { t.Put(kObservations, o.ID, o) })
		c.Audit("record observation", nameOf("plume_observation", o.ID), "volcano", o.Volcano)
		c.Reply(201, observationOut(*o))
	})
	s.handle(mux, "PUT /v1/observations/{id}", update, func(c *call) {
		b := c.Object(false)
		var o *Observation
		c.write(func(t tx) {
			cur := mustObservation(t, c.Path("id"))
			o = parseObservation(b, c.Now)
			o.ID, o.CreatedBy, o.CreatedAt, o.UpdatedAt = cur.ID, cur.CreatedBy, cur.CreatedAt, c.Now
			t.Put(kObservations, o.ID, o)
		})
		c.Audit("update observation", nameOf("plume_observation", o.ID))
		c.Reply(200, observationOut(*o))
	})
	s.handle(mux, "DELETE /v1/observations/{id}", update, func(c *call) {
		id := c.Path("id")
		c.write(func(t tx) {
			mustObservation(t, id)
			for _, n := range allNotices(t, nil) {
				if !slices.Contains(n.ObservationIDs, id) {
					continue
				}
				if n.Status != "draft" {
					api.Conflict("notice %s cites this observation; it is kept with the notice", str(n.Number))
				}
			}
			for _, n := range allNotices(t, map[string]string{"status": "draft"}) {
				if i := slices.Index(n.ObservationIDs, id); i >= 0 {
					n.ObservationIDs = slices.Delete(n.ObservationIDs, i, i+1)
					putNotice(t, n)
				}
			}
			t.Del(kObservations, id)
		})
		c.Audit("delete observation", nameOf("plume_observation", id))
		c.Reply(204, nil)
	})
}

func mustObservation(t tx, id string) *Observation {
	o, ok := getObservation(t, id)
	if !ok {
		api.NotFound("observation", id)
	}
	return o
}

func pick(b map[string]any, key string, values []string, dflt string) string {
	v, ok := b[key]
	if !ok || v == nil {
		return dflt
	}
	s, isStr := v.(string)
	if !isStr || !slices.Contains(values, s) {
		api.Invalid("%s must be one of %s", key, strings.Join(values, ", "))
	}
	return s
}

func parseObservation(b map[string]any, now time.Time) *Observation {
	o := &Observation{Frames: []Frame{}}
	o.Volcano, _ = b["volcano"].(string)
	if o.Volcano == "" {
		api.Invalid("volcano is required")
	}
	at, _ := b["observed_at"].(string)
	t, err := time.Parse(time.RFC3339, at)
	if err != nil {
		api.Invalid("observed_at must be a date-time")
	}
	if t.After(now.Add(5 * time.Minute)) {
		api.Invalid("observed_at is in the future")
	}
	o.ObservedAt = t.UTC()
	if h, ok := b["height_m"]; ok && h != nil {
		f, isNum := h.(float64)
		if !isNum || math.IsNaN(f) || f <= 0 || f > 40000 {
			api.Invalid("height_m must be between 0 and 40000 m, or null")
		}
		o.HeightM = &f
	}
	o.HeightRef = pick(b, "height_ref", heightRefs, "amsl")
	o.TopObscured, _ = b["top_obscured"].(bool)
	o.Direction = pick(b, "direction", obsDirections, "unknown")
	o.Source = pick(b, "source", obsSources, "visual")
	o.Colour = pick(b, "colour", obsColours, "unknown")
	o.Notes, _ = b["notes"].(string)
	if utf8Len(o.Notes) > 2000 {
		api.Invalid("notes are limited to 2000 characters")
	}
	frames, _ := b["frames"].([]any)
	if len(frames) > 6 {
		api.Invalid("at most 6 camera frames")
	}
	for _, x := range frames {
		m, _ := x.(map[string]any)
		sid, ok1 := m["sid"].(string)
		sha, ok2 := m["sha256"].(string)
		start, ok3 := m["start"].(string)
		if !ok1 || !ok2 || !ok3 || sid == "" || sha == "" {
			api.Invalid("each frame needs sid, sha256 and start")
		}
		station, _ := m["station"].(string)
		o.Frames = append(o.Frames, Frame{SID: sid, SHA256: sha, Start: start, Station: station})
	}
	return o
}

func (s *Service) settingsRoutes(mux *http.ServeMux) {
	const (
		read   = "aviation.settings.read"
		update = "aviation.settings.update"
	)
	s.handle(mux, "GET /v1/settings", read, func(c *call) {
		c.read(func(t tx) { c.Reply(200, getSettings(t)) })
	})
	s.handle(mux, "PUT /v1/settings", update, func(c *call) {
		st := parseSettings(c.Object(false))
		st.UpdatedAt, st.UpdatedBy = &c.Now, c.Actor
		c.write(func(t tx) { t.Put(kSettings, "settings", st) })
		c.Audit("update settings", "aviation settings", "two_person_rule", st.TwoPersonRule, "aftn", st.AFTN.Enabled)
		c.Reply(200, st)
	})
	s.handle(mux, "GET /v1/recipients", read, func(c *call) {
		c.read(func(t tx) {
			out := []recipientOut{}
			for _, r := range allRecipients(t) {
				out = append(out, recipientOut(*r))
			}
			c.Reply(200, map[string]any{"recipients": out})
		})
	})
	s.handle(mux, "POST /v1/recipients", update, func(c *call) {
		b := c.Object(false)
		var r *Recipient
		c.write(func(t tx) {
			r = parseRecipient(t, b, "")
			r.ID = api.NewID("rcp")
			t.Put(kRecipients, r.ID, r)
		})
		c.Audit("add recipient", nameOf("aviation_recipient", r.ID), "channel", r.Channel)
		c.Reply(201, recipientOut(*r))
	})
	s.handle(mux, "PUT /v1/recipients/{id}", update, func(c *call) {
		b := c.Object(false)
		var r *Recipient
		c.write(func(t tx) {
			cur := mustRecipient(t, c.Path("id"))
			r = parseRecipient(t, b, cur.ID)
			r.ID = cur.ID
			t.Put(kRecipients, r.ID, r)
		})
		c.Audit("update recipient", nameOf("aviation_recipient", r.ID))
		c.Reply(200, recipientOut(*r))
	})
	s.handle(mux, "DELETE /v1/recipients/{id}", update, func(c *call) {
		id := c.Path("id")
		c.write(func(t tx) {
			mustRecipient(t, id)
			t.Del(kRecipients, id)
		})
		c.Audit("delete recipient", nameOf("aviation_recipient", id))
		c.Reply(204, nil)
	})
}

func mustRecipient(t tx, id string) *Recipient {
	r, ok := getRecipient(t, id)
	if !ok {
		api.NotFound("recipient", id)
	}
	return r
}

func parseRecipient(t tx, b map[string]any, id string) *Recipient {
	r := &Recipient{Active: true}
	name, _ := b["display_name"].(string)
	r.DisplayName = strings.TrimSpace(name)
	if r.DisplayName == "" {
		api.Invalid("display_name is required")
	}
	if utf8Len(r.DisplayName) > 200 {
		api.Invalid("display_name is limited to 200 characters")
	}
	r.Kind, _ = b["kind"].(string)
	if !slices.Contains(recipientKinds, r.Kind) {
		api.Invalid("kind must be one of %s", strings.Join(recipientKinds, ", "))
	}
	r.Channel, _ = b["channel"].(string)
	if r.Channel != "email" && r.Channel != "aftn" {
		api.Invalid("channel must be email or aftn")
	}
	addr, _ := b["address"].(string)
	addr = strings.TrimSpace(addr)
	if r.Channel == "email" {
		addr = strings.ToLower(addr)
		if !emailRe.MatchString(addr) || len(addr) > 254 {
			api.Invalid("address must be an email address")
		}
		if cid, ok := b["broadcast_contact_id"].(string); ok && cid != "" {
			r.BroadcastContactID = &cid
		}
	} else {
		addr = strings.ToUpper(addr)
		if !aftnAddressRe.MatchString(addr) {
			api.Invalid("an AFTN address is 8 letters (location, organisation, department)")
		}
	}
	r.Address = addr
	for _, x := range allRecipients(t) {
		if x.ID != id && x.Channel == r.Channel && x.Address == addr {
			api.Conflict("%s is already a recipient", addr)
		}
	}
	if a, ok := b["active"].(bool); ok {
		r.Active = a
	}
	r.Notes, _ = b["notes"].(string)
	r.Notes = truncate(r.Notes, 1000)
	return r
}

func parseSettings(b map[string]any) *Settings {
	s := defaultSettings()
	svo, _ := b["svo"].(string)
	s.SVO = strings.TrimSpace(svo)
	if s.SVO == "" {
		api.Invalid("svo is required")
	}
	if utf8Len(s.SVO) > maxSVO {
		api.Invalid("svo is limited to 256 characters")
	}
	contacts, _ := b["contacts"].(string)
	s.Contacts = strings.TrimSpace(contacts)
	if s.Contacts == "" {
		api.Invalid("contacts are required")
	}
	if utf8Len(s.Contacts) > maxContacts {
		api.Invalid("contacts are limited to 128 characters")
	}
	r, ok := b["reissue"].(map[string]any)
	if !ok {
		api.Invalid("reissue must be an object")
	}
	whole := func(key string, maxV int) *int {
		v, ok := r[key]
		if !ok || v == nil {
			return nil
		}
		f, isNum := v.(float64)
		if !isNum || f != math.Trunc(f) || f < 1 || f > float64(maxV) {
			api.Invalid("reissue.%s must be a whole number from 1 to %d, or null", key, maxV)
		}
		return intp(int(f))
	}
	honour := true
	if h, ok := r["honour_next_by"].(bool); ok {
		honour = h
	}
	s.Reissue = Reissue{YellowDays: whole("yellow_days", 90), OrangeDays: whole("orange_days", 90), RedHours: whole("red_hours", 240),
		EruptionHours: whole("eruption_hours", 168), HonourNextBy: honour}
	a, ok := b["aftn"].(map[string]any)
	if !ok {
		api.Invalid("aftn must be an object")
	}
	s.AFTN.Enabled, _ = a["enabled"].(bool)
	orig, _ := a["originator"].(string)
	s.AFTN.Originator = strings.ToUpper(strings.TrimSpace(orig))
	if s.AFTN.Enabled && !aftnAddressRe.MatchString(s.AFTN.Originator) {
		api.Invalid("aftn.originator must be an 8-letter AFTN address")
	}
	if p, _ := a["priority"].(string); p == "GG" {
		s.AFTN.Priority = "GG"
	}
	if num, ok := b["numbering"].(map[string]any); ok {
		carry, _ := num["carry_over"].([]any)
		for _, x := range carry {
			m, _ := x.(map[string]any)
			v, _ := m["volcano"].(string)
			y, ok1 := m["year"].(float64)
			n, ok2 := m["last_number"].(float64)
			if v == "" || !ok1 || !ok2 || y != math.Trunc(y) || n != math.Trunc(n) || n < 0 {
				api.Invalid("each carry_over needs volcano, year and last_number")
			}
			s.Numbering.CarryOver = append(s.Numbering.CarryOver, CarryOver{Volcano: v, Year: int(y), LastNumber: int(n)})
		}
	}
	p, _ := b["broadcast_priority"].(string)
	if !slices.Contains(priorities, p) {
		api.Invalid("broadcast_priority is not valid")
	}
	s.BroadcastPriority = p
	cu, _ := b["cloud_unit"].(string)
	if !slices.Contains(heightUnits, cu) {
		api.Invalid("cloud_unit must be M, KM or FT")
	}
	s.CloudUnit = cu
	eu, _ := b["elev_unit"].(string)
	if !slices.Contains(elevUnits, eu) {
		api.Invalid("elev_unit must be M or FT")
	}
	s.ElevUnit = eu
	s.TwoPersonRule, _ = b["two_person_rule"].(bool)
	types, _ := b["eruption_types"].([]any)
	for _, x := range types {
		if v, ok := x.(string); ok && v != "" && !slices.Contains(s.EruptionTypes, v) {
			s.EruptionTypes = append(s.EruptionTypes, v)
		}
	}
	sort.Strings(s.EruptionTypes)
	return s
}
