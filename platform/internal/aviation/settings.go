package aviation

import (
	"math"
	"net/http"
	"regexp"
	"slices"
	"sort"
	"strings"
	"time"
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
		q := c.r.URL.Query()
		volcano := q.Get("volcano")
		from, to := queryTime(q.Get("from"), "from"), queryTime(q.Get("to"), "to")
		c.read(func(t tx) {
			where := map[string]string{}
			if volcano != "" {
				where["volcano"] = volcano
			}
			var all []*Observation
			t.list(kObservations, query{where: where}, &all)
			out := []observationOut{}
			for _, o := range all {
				if (from != nil && o.ObservedAt.Before(*from)) || (to != nil && !o.ObservedAt.Before(*to)) {
					continue
				}
				out = append(out, observationOut(*o))
			}
			c.reply(200, map[string]any{"observations": out})
		})
	})
	s.handle(mux, "GET /v1/observations/{id}", list, func(c *call) {
		c.read(func(t tx) { c.reply(200, observationOut(*mustObservation(t, c.path("id")))) })
	})
	s.handle(mux, "POST /v1/observations", update, func(c *call) {
		o := parseObservation(c.decode(false), c.now)
		o.ID, o.CreatedBy, o.CreatedAt, o.UpdatedAt = newID("obs"), c.actor, c.now, c.now
		c.write(func(t tx) { t.put(kObservations, o.ID, o) })
		c.audit("record observation", nameOf("plume_observation", o.ID), "volcano", o.Volcano)
		c.reply(201, observationOut(*o))
	})
	s.handle(mux, "PUT /v1/observations/{id}", update, func(c *call) {
		b := c.decode(false)
		var o *Observation
		c.write(func(t tx) {
			cur := mustObservation(t, c.path("id"))
			o = parseObservation(b, c.now)
			o.ID, o.CreatedBy, o.CreatedAt, o.UpdatedAt = cur.ID, cur.CreatedBy, cur.CreatedAt, c.now
			t.put(kObservations, o.ID, o)
		})
		c.audit("update observation", nameOf("plume_observation", o.ID))
		c.reply(200, observationOut(*o))
	})
	s.handle(mux, "DELETE /v1/observations/{id}", update, func(c *call) {
		id := c.path("id")
		c.write(func(t tx) {
			mustObservation(t, id)
			for _, n := range allNotices(t, nil) {
				if !slices.Contains(n.ObservationIDs, id) {
					continue
				}
				if n.Status != "draft" {
					conflict("notice %s cites this observation; it is kept with the notice", str(n.Number))
				}
			}
			for _, n := range allNotices(t, map[string]string{"status": "draft"}) {
				if i := slices.Index(n.ObservationIDs, id); i >= 0 {
					n.ObservationIDs = slices.Delete(n.ObservationIDs, i, i+1)
					putNotice(t, n)
				}
			}
			t.del(kObservations, id)
		})
		c.audit("delete observation", nameOf("plume_observation", id))
		c.reply(204, nil)
	})
}

func mustObservation(t tx, id string) *Observation {
	o, ok := getObservation(t, id)
	if !ok {
		notFound("observation %s", id)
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
		invalid("%s must be one of %s", key, strings.Join(values, ", "))
	}
	return s
}

func parseObservation(b map[string]any, now time.Time) *Observation {
	o := &Observation{Frames: []Frame{}}
	o.Volcano, _ = b["volcano"].(string)
	if o.Volcano == "" {
		invalid("volcano is required")
	}
	at, _ := b["observed_at"].(string)
	t, err := time.Parse(time.RFC3339, at)
	if err != nil {
		invalid("observed_at must be a date-time")
	}
	if t.After(now.Add(5 * time.Minute)) {
		invalid("observed_at is in the future")
	}
	o.ObservedAt = t.UTC()
	if h, ok := b["height_m"]; ok && h != nil {
		f, isNum := h.(float64)
		if !isNum || math.IsNaN(f) || f <= 0 || f > 40000 {
			invalid("height_m must be between 0 and 40000 m, or null")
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
		invalid("notes are limited to 2000 characters")
	}
	frames, _ := b["frames"].([]any)
	if len(frames) > 6 {
		invalid("at most 6 camera frames")
	}
	for _, x := range frames {
		m, _ := x.(map[string]any)
		sid, ok1 := m["sid"].(string)
		sha, ok2 := m["sha256"].(string)
		start, ok3 := m["start"].(string)
		if !ok1 || !ok2 || !ok3 || sid == "" || sha == "" {
			invalid("each frame needs sid, sha256 and start")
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
		c.read(func(t tx) { c.reply(200, getSettings(t)) })
	})
	s.handle(mux, "PUT /v1/settings", update, func(c *call) {
		st := parseSettings(c.decode(false))
		st.UpdatedAt, st.UpdatedBy = &c.now, c.actor
		c.write(func(t tx) { t.put(kSettings, "settings", st) })
		c.audit("update settings", "aviation settings", "two_person_rule", st.TwoPersonRule, "aftn", st.AFTN.Enabled)
		c.reply(200, st)
	})
	s.handle(mux, "GET /v1/recipients", read, func(c *call) {
		c.read(func(t tx) {
			out := []recipientOut{}
			for _, r := range allRecipients(t) {
				out = append(out, recipientOut(*r))
			}
			c.reply(200, map[string]any{"recipients": out})
		})
	})
	s.handle(mux, "POST /v1/recipients", update, func(c *call) {
		b := c.decode(false)
		var r *Recipient
		c.write(func(t tx) {
			r = parseRecipient(t, b, "")
			r.ID = newID("rcp")
			t.put(kRecipients, r.ID, r)
		})
		c.audit("add recipient", nameOf("aviation_recipient", r.ID), "channel", r.Channel)
		c.reply(201, recipientOut(*r))
	})
	s.handle(mux, "PUT /v1/recipients/{id}", update, func(c *call) {
		b := c.decode(false)
		var r *Recipient
		c.write(func(t tx) {
			cur := mustRecipient(t, c.path("id"))
			r = parseRecipient(t, b, cur.ID)
			r.ID = cur.ID
			t.put(kRecipients, r.ID, r)
		})
		c.audit("update recipient", nameOf("aviation_recipient", r.ID))
		c.reply(200, recipientOut(*r))
	})
	s.handle(mux, "DELETE /v1/recipients/{id}", update, func(c *call) {
		id := c.path("id")
		c.write(func(t tx) {
			mustRecipient(t, id)
			t.del(kRecipients, id)
		})
		c.audit("delete recipient", nameOf("aviation_recipient", id))
		c.reply(204, nil)
	})
}

func mustRecipient(t tx, id string) *Recipient {
	r, ok := getRecipient(t, id)
	if !ok {
		notFound("recipient %s", id)
	}
	return r
}

func parseRecipient(t tx, b map[string]any, id string) *Recipient {
	r := &Recipient{Active: true}
	name, _ := b["display_name"].(string)
	r.DisplayName = strings.TrimSpace(name)
	if r.DisplayName == "" {
		invalid("display_name is required")
	}
	if utf8Len(r.DisplayName) > 200 {
		invalid("display_name is limited to 200 characters")
	}
	r.Kind, _ = b["kind"].(string)
	if !slices.Contains(recipientKinds, r.Kind) {
		invalid("kind must be one of %s", strings.Join(recipientKinds, ", "))
	}
	r.Channel, _ = b["channel"].(string)
	if r.Channel != "email" && r.Channel != "aftn" {
		invalid("channel must be email or aftn")
	}
	addr, _ := b["address"].(string)
	addr = strings.TrimSpace(addr)
	if r.Channel == "email" {
		addr = strings.ToLower(addr)
		if !emailRe.MatchString(addr) || len(addr) > 254 {
			invalid("address must be an email address")
		}
		if cid, ok := b["broadcast_contact_id"].(string); ok && cid != "" {
			r.BroadcastContactID = &cid
		}
	} else {
		addr = strings.ToUpper(addr)
		if !aftnAddressRe.MatchString(addr) {
			invalid("an AFTN address is 8 letters (location, organisation, department)")
		}
	}
	r.Address = addr
	for _, x := range allRecipients(t) {
		if x.ID != id && x.Channel == r.Channel && x.Address == addr {
			conflict("%s is already a recipient", addr)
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
		invalid("svo is required")
	}
	if utf8Len(s.SVO) > maxSVO {
		invalid("svo is limited to 256 characters")
	}
	contacts, _ := b["contacts"].(string)
	s.Contacts = strings.TrimSpace(contacts)
	if s.Contacts == "" {
		invalid("contacts are required")
	}
	if utf8Len(s.Contacts) > maxContacts {
		invalid("contacts are limited to 128 characters")
	}
	r, ok := b["reissue"].(map[string]any)
	if !ok {
		invalid("reissue must be an object")
	}
	whole := func(key string, maxV int) *int {
		v, ok := r[key]
		if !ok || v == nil {
			return nil
		}
		f, isNum := v.(float64)
		if !isNum || f != math.Trunc(f) || f < 1 || f > float64(maxV) {
			invalid("reissue.%s must be a whole number from 1 to %d, or null", key, maxV)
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
		invalid("aftn must be an object")
	}
	s.AFTN.Enabled, _ = a["enabled"].(bool)
	orig, _ := a["originator"].(string)
	s.AFTN.Originator = strings.ToUpper(strings.TrimSpace(orig))
	if s.AFTN.Enabled && !aftnAddressRe.MatchString(s.AFTN.Originator) {
		invalid("aftn.originator must be an 8-letter AFTN address")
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
				invalid("each carry_over needs volcano, year and last_number")
			}
			s.Numbering.CarryOver = append(s.Numbering.CarryOver, CarryOver{Volcano: v, Year: int(y), LastNumber: int(n)})
		}
	}
	p, _ := b["broadcast_priority"].(string)
	if !slices.Contains(priorities, p) {
		invalid("broadcast_priority is not valid")
	}
	s.BroadcastPriority = p
	cu, _ := b["cloud_unit"].(string)
	if !slices.Contains(heightUnits, cu) {
		invalid("cloud_unit must be M, KM or FT")
	}
	s.CloudUnit = cu
	eu, _ := b["elev_unit"].(string)
	if !slices.Contains(elevUnits, eu) {
		invalid("elev_unit must be M or FT")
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
