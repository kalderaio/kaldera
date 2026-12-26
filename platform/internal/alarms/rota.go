package alarms

import (
	"fmt"
	"math"
	"net/http"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/api"
	"github.com/openkaldera/kaldera/platform/internal/apierr"
	"github.com/openkaldera/kaldera/platform/internal/docstore"
)

func (tm *Team) shiftLen() time.Duration {
	return time.Duration(max(1, tm.Rotation.ShiftHours)) * time.Hour
}

func (tm *Team) shiftIndex(at time.Time) int {
	return int(math.Floor(float64(at.Sub(tm.Rotation.Anchor)) / float64(tm.shiftLen())))
}

func (tm *Team) shiftStart(i int) time.Time {
	return tm.Rotation.Anchor.Add(time.Duration(i) * tm.shiftLen())
}

func (tm *Team) rotationAt(i int) string {
	n := len(tm.Rotation.Order)
	if n == 0 {
		return ""
	}
	return tm.Rotation.Order[((i%n)+n)%n]
}

// Duty is who is on duty at a moment: the primary (the rotation, or an override), the secondary (the next in the
// rotation) and the duty head, and until when it holds.
type Duty struct {
	Primary    string    `json:"primary"`
	Secondary  string    `json:"secondary"`
	Head       string    `json:"head"`
	Shift      int       `json:"shift"`
	ShiftStart time.Time `json:"shift_start"`
	ShiftEnd   time.Time `json:"shift_end"`
	OverrideID string    `json:"override_id"`
	Until      time.Time `json:"until"`
}

func (d Duty) target(target string, tm *Team) string {
	switch target {
	case "primary":
		return d.Primary
	case "secondary":
		return d.Secondary
	default:
		return tm.Head
	}
}

func dutyAt(tm *Team, ovs []Override, at time.Time) Duty {
	i := tm.shiftIndex(at)
	d := Duty{Primary: tm.rotationAt(i), Head: tm.Head, Shift: i, ShiftStart: tm.shiftStart(i), ShiftEnd: tm.shiftStart(i + 1)}
	d.Until = d.ShiftEnd
	var cover *Override
	for k := range ovs {
		o := &ovs[k]
		if !o.Start.After(at) && o.End.After(at) && (cover == nil || o.CreatedAt.After(cover.CreatedAt)) {
			cover = o
		}
		if o.Start.After(at) && o.Start.Before(d.Until) {
			d.Until = o.Start
		}
	}
	if cover != nil {
		d.Primary, d.OverrideID = cover.Email, cover.ID
		if cover.End.Before(d.Until) {
			d.Until = cover.End
		}
	}
	for k := 1; k < len(tm.Rotation.Order); k++ {
		if p := tm.rotationAt(i + k); p != d.Primary {
			d.Secondary = p
			break
		}
	}
	return d
}

// Segment is a stretch of primary duty by one person.
type Segment struct {
	Start      time.Time `json:"start"`
	End        time.Time `json:"end"`
	Email      string    `json:"email"`
	Kind       string    `json:"kind"` // rotation, override, swap
	OverrideID string    `json:"override_id"`
	Shift      int       `json:"shift"`
}

func segments(tm *Team, ovs []Override, from, to time.Time) []Segment {
	cuts := []time.Time{from, to}
	for i := tm.shiftIndex(from) + 1; tm.shiftStart(i).Before(to); i++ {
		cuts = append(cuts, tm.shiftStart(i))
	}
	for _, o := range ovs {
		for _, x := range []time.Time{o.Start, o.End} {
			if x.After(from) && x.Before(to) {
				cuts = append(cuts, x)
			}
		}
	}
	sort.Slice(cuts, func(i, j int) bool { return cuts[i].Before(cuts[j]) })
	out := []Segment{}
	byID := map[string]*Override{}
	for k := range ovs {
		byID[ovs[k].ID] = &ovs[k]
	}
	for k := 0; k+1 < len(cuts); k++ {
		a, b := cuts[k], cuts[k+1]
		if !b.After(a) {
			continue
		}
		d := dutyAt(tm, ovs, a)
		seg := Segment{Start: a, End: b, Email: d.Primary, Kind: "rotation", OverrideID: d.OverrideID, Shift: d.Shift}
		if o := byID[d.OverrideID]; o != nil {
			seg.Kind = o.Kind
		}
		if n := len(out); n > 0 && out[n-1].Email == seg.Email && out[n-1].OverrideID == seg.OverrideID && out[n-1].Shift == seg.Shift {
			out[n-1].End = b
			continue
		}
		out = append(out, seg)
	}
	return out
}

// Handoff is the next change of primary duty.
type Handoff struct {
	At   time.Time `json:"at"`
	From string    `json:"from"`
	To   string    `json:"to"`
}

func nextHandoff(tm *Team, ovs []Override, now time.Time) *Handoff {
	cur := dutyAt(tm, ovs, now)
	at := cur.Until
	for range 200 {
		d := dutyAt(tm, ovs, at)
		if d.Primary != cur.Primary {
			return &Handoff{At: at, From: cur.Primary, To: d.Primary}
		}
		at = d.Until
	}
	return nil
}

func teamOverrides(t tx, team string) []Override {
	var list []Override
	t.List(kOverrides, docstore.Query{Where: map[string]string{"team_id": team}}, &list)
	return list
}

func allTeams(t tx) []Team {
	var list []Team
	t.List(kTeams, docstore.Query{}, &list)
	sort.Slice(list, func(i, j int) bool { return list[i].DisplayName < list[j].DisplayName })
	return list
}

func getTeam(t tx, id string) Team {
	var tm Team
	if !t.Get(kTeams, id, &tm) {
		api.NotFound("team", id)
	}
	return tm
}

type teamOut struct {
	Name string `json:"name"`
	*Team
	OnDuty Duty     `json:"on_duty"`
	Next   *Handoff `json:"next_handover"`
}

func teamView(t tx, tm Team, now time.Time) teamOut {
	ovs := teamOverrides(t, tm.ID)
	tm.Members, tm.Escalation, tm.Channels, tm.Rotation.Order = nz(tm.Members), nz(tm.Escalation), nz(tm.Channels), nz(tm.Rotation.Order)
	return teamOut{Name: nameOf("alarm_team", tm.ID), Team: &tm, OnDuty: dutyAt(&tm, ovs, now), Next: nextHandoff(&tm, ovs, now)}
}

type overrideOut struct {
	Name string `json:"name"`
	*Override
}

func overrideView(o Override) overrideOut {
	return overrideOut{Name: nameOf("rota_override", o.ID), Override: &o}
}

func handoverID(team string, shift int) string { return team + "." + strconv.Itoa(shift) }

func (s *Service) rotaRoutes(mux *http.ServeMux) {
	s.handle(mux, "GET /v1/teams", pRotaRead, func(c *call) {
		out := []teamOut{}
		c.read(func(t tx) {
			for _, tm := range allTeams(t) {
				out = append(out, teamView(t, tm, c.Now))
			}
		})
		c.Reply(200, map[string]any{"teams": out})
	})
	s.handle(mux, "GET /v1/teams/{id}", pRotaRead, func(c *call) {
		var out teamOut
		c.read(func(t tx) { out = teamView(t, getTeam(t, c.Path("id")), c.Now) })
		c.Reply(200, out)
	})
	s.handle(mux, "POST /v1/teams", pSettings, func(c *call) {
		b := c.Object(false)
		var out teamOut
		c.write(func(t tx) {
			tm := teamInput(b, nil)
			for _, x := range allTeams(t) {
				if strings.EqualFold(x.DisplayName, tm.DisplayName) {
					api.Refuse(apierr.AlreadyExists, "a team named %s already exists", tm.DisplayName)
				}
			}
			tm.ID, tm.UpdatedAt, tm.UpdatedBy = api.NewID("tm"), c.Now, c.Actor
			t.Put(kTeams, tm.ID, &tm)
			out = teamView(t, tm, c.Now)
		})
		c.Audit("team created", out.Name)
		c.Reply(201, out)
	})
	s.handle(mux, "PUT /v1/teams/{id}", pSettings, func(c *call) {
		b := c.Object(false)
		var out teamOut
		c.write(func(t tx) {
			cur := getTeam(t, c.Path("id"))
			tm := teamInput(b, &cur)
			for _, x := range allTeams(t) {
				if x.ID != tm.ID && strings.EqualFold(x.DisplayName, tm.DisplayName) {
					api.Refuse(apierr.AlreadyExists, "a team named %s already exists", tm.DisplayName)
				}
			}
			tm.UpdatedAt, tm.UpdatedBy = c.Now, c.Actor
			t.Put(kTeams, tm.ID, &tm)
			out = teamView(t, tm, c.Now)
		})
		c.Audit("team updated", out.Name)
		c.Reply(200, out)
	})
	s.handle(mux, "DELETE /v1/teams/{id}", pSettings, func(c *call) {
		id := c.Path("id")
		c.write(func(t tx) {
			getTeam(t, id)
			for _, r := range allRules(t) {
				if r.TeamID == id {
					api.Refuse(apierr.AlarmsTeamInUse, "rule %s routes alarms to this team: change it first", r.DisplayName)
				}
			}
			for _, o := range teamOverrides(t, id) {
				t.Del(kOverrides, o.ID)
			}
			t.Del(kTeams, id)
		})
		c.Audit("team deleted", nameOf("alarm_team", id))
		c.Reply(204, nil)
	})
	s.handle(mux, "GET /v1/rota", pRotaRead, func(c *call) {
		from, to := c.Now.Add(-12*time.Hour), c.Now.Add(7*24*time.Hour)
		if v := c.Query("from"); v != "" {
			from = parseQueryTime(v, "from")
		}
		if v := c.Query("to"); v != "" {
			to = parseQueryTime(v, "to")
		}
		if !to.After(from) || to.Sub(from) > 62*24*time.Hour {
			api.BadField("to", "to must be after from, and at most 62 days later")
		}
		team := c.Query("team")
		type teamRota struct {
			TeamID      string     `json:"team_id"`
			DisplayName string     `json:"display_name"`
			Members     []Member   `json:"members"`
			Head        string     `json:"head"`
			ShiftHours  int        `json:"shift_hours"`
			OnDuty      Duty       `json:"on_duty"`
			Next        *Handoff   `json:"next_handover"`
			Segments    []Segment  `json:"segments"`
			Handovers   []Handover `json:"handovers"`
		}
		out := []teamRota{}
		c.read(func(t tx) {
			for _, tm := range allTeams(t) {
				if team != "" && tm.ID != team {
					continue
				}
				ovs := teamOverrides(t, tm.ID)
				var hs []Handover
				t.List(kHandovers, docstore.Query{Where: map[string]string{"team_id": tm.ID}}, &hs)
				in := []Handover{}
				for _, h := range hs {
					if h.End.After(from) && h.Start.Before(to) {
						in = append(in, h)
					}
				}
				out = append(out, teamRota{TeamID: tm.ID, DisplayName: tm.DisplayName, Members: nz(tm.Members), Head: tm.Head, ShiftHours: tm.Rotation.ShiftHours,
					OnDuty: dutyAt(&tm, ovs, c.Now), Next: nextHandoff(&tm, ovs, c.Now), Segments: segments(&tm, ovs, from, to), Handovers: in})
			}
		})
		c.Reply(200, map[string]any{"from": from, "to": to, "now": c.Now, "teams": out})
	})
	s.handle(mux, "GET /v1/overrides", pRotaRead, func(c *call) {
		team := c.Query("team")
		out := []overrideOut{}
		c.read(func(t tx) {
			var list []Override
			if team != "" {
				list = teamOverrides(t, team)
			} else {
				t.List(kOverrides, docstore.Query{}, &list)
			}
			for _, o := range list {
				if o.End.After(c.Now.Add(-7 * 24 * time.Hour)) {
					out = append(out, overrideView(o))
				}
			}
		})
		sort.Slice(out, func(i, j int) bool { return out[i].Start.Before(out[j].Start) })
		c.Reply(200, map[string]any{"overrides": out})
	})
	s.handle(mux, "POST /v1/overrides", pRotaUpdate, func(c *call) {
		b := c.Object(false)
		start, end := anyTime(b, "start", true), anyTime(b, "end", true)
		email := strings.ToLower(*b.Text("email", 320, true))
		reason := deref(b.Text("reason", 500, false))
		var out overrideOut
		c.write(func(t tx) {
			tm := getTeam(t, *b.Text("team_id", 80, true))
			if !end.After(*start) || end.Sub(*start) > 31*24*time.Hour {
				api.BadField("end", "end must be after start, and at most 31 days later")
			}
			if !end.After(c.Now) {
				api.BadField("end", "the override must end in the future")
			}
			if tm.member(email) == nil {
				api.BadField("email", "%s is not a member of %s", email, tm.DisplayName)
			}
			o := Override{ID: api.NewID("ov"), TeamID: tm.ID, Start: *start, End: *end, Email: email, Kind: "override", Reason: reason,
				Replaces: dutyAt(&tm, teamOverrides(t, tm.ID), *start).Primary, CreatedAt: c.Now, CreatedBy: c.Actor}
			if o.Replaces == email {
				api.BadField("email", "%s is already on duty then", email)
			}
			t.Put(kOverrides, o.ID, &o)
			out = overrideView(o)
		})
		c.Audit("override created", out.Name, "email", email)
		c.Reply(201, out)
	})
	s.handle(mux, "POST /v1/swaps", pRotaUpdate, func(c *call) {
		b := c.Object(false)
		a, z := int(*b.Number("shift_a", -1e6, 1e6, true)), int(*b.Number("shift_b", -1e6, 1e6, true))
		reason := deref(b.Text("reason", 500, false))
		var out []overrideOut
		c.write(func(t tx) {
			tm := getTeam(t, *b.Text("team_id", 80, true))
			if a == z {
				api.Bad("pick two different shifts")
			}
			pa, pz := tm.rotationAt(a), tm.rotationAt(z)
			if pa == pz {
				api.Bad("both shifts are %s's", pa)
			}
			if !tm.shiftStart(a+1).After(c.Now) || !tm.shiftStart(z+1).After(c.Now) {
				api.Bad("a shift that is over cannot be swapped")
			}
			swap := api.NewID("sw")
			for _, x := range []struct {
				shift   int
				by, was string
			}{{a, pz, pa}, {z, pa, pz}} {
				o := Override{ID: api.NewID("ov"), TeamID: tm.ID, Start: tm.shiftStart(x.shift), End: tm.shiftStart(x.shift + 1), Email: x.by, Replaces: x.was,
					Kind: "swap", SwapID: swap, Reason: reason, CreatedAt: c.Now, CreatedBy: c.Actor}
				t.Put(kOverrides, o.ID, &o)
				out = append(out, overrideView(o))
			}
		})
		c.Audit("shifts swapped", out[0].Name, "shifts", []int{a, z})
		c.Reply(201, map[string]any{"overrides": out})
	})
	s.handle(mux, "DELETE /v1/overrides/{id}", pRotaUpdate, func(c *call) {
		id := c.Path("id")
		c.write(func(t tx) {
			var o Override
			if !t.Get(kOverrides, id, &o) {
				api.NotFound("override", id)
			}
			ids := []string{o.ID}
			if o.SwapID != "" {
				for _, x := range teamOverrides(t, o.TeamID) {
					if x.SwapID == o.SwapID && x.ID != o.ID {
						ids = append(ids, x.ID)
					}
				}
			}
			t.Del(kOverrides, ids...)
		})
		c.Audit("override deleted", nameOf("rota_override", id))
		c.Reply(204, nil)
	})
	s.handle(mux, "GET /v1/handovers", pRotaRead, func(c *call) {
		team := c.Query("team")
		out := []Handover{}
		c.read(func(t tx) {
			var list []Handover
			if team != "" {
				t.List(kHandovers, docstore.Query{Where: map[string]string{"team_id": team}}, &list)
			} else {
				t.List(kHandovers, docstore.Query{}, &list)
			}
			out = append(out, list...)
		})
		sort.Slice(out, func(i, j int) bool { return out[i].Start.After(out[j].Start) })
		if len(out) > 100 {
			out = out[:100]
		}
		c.Reply(200, map[string]any{"handovers": out})
	})
	s.handle(mux, "PUT /v1/handovers/{team}/{shift}", pRotaUpdate, func(c *call) {
		shift, err := strconv.Atoi(c.Path("shift"))
		if err != nil {
			api.BadField("shift", "shift must be a shift number")
		}
		note := *c.Object(false).Text("note", 4000, true)
		var out Handover
		c.write(func(t tx) {
			tm := getTeam(t, c.Path("team"))
			if shift > tm.shiftIndex(c.Now) {
				api.Bad("a handover note is written during or after its shift")
			}
			start := tm.shiftStart(shift)
			d := dutyAt(&tm, teamOverrides(t, tm.ID), start.Add(tm.shiftLen()/2))
			out = Handover{ID: handoverID(tm.ID, shift), TeamID: tm.ID, Shift: shift, Start: start, End: tm.shiftStart(shift + 1), Email: d.Primary,
				Note: note, By: c.Actor, At: c.Now}
			t.Put(kHandovers, out.ID, &out)
		})
		c.Audit("handover note written", nameOf("alarm_team", out.TeamID), "shift", shift)
		c.Reply(200, out)
	})
}

func parseQueryTime(v, key string) time.Time {
	t, err := time.Parse(time.RFC3339Nano, v)
	if err != nil {
		api.BadField(key, "%s must be an RFC 3339 time", key)
	}
	return t.UTC()
}

func anyTime(b api.Object, key string, required bool) *time.Time {
	v, ok := b[key]
	if !ok || v == nil {
		if required {
			api.Required(key)
		}
		return nil
	}
	s, _ := v.(string)
	t := parseQueryTime(s, key)
	return &t
}

var shiftHours = []int{4, 6, 8, 12, 24, 48, 72, 168}

func teamInput(b api.Object, cur *Team) Team {
	tm := Team{Channels: []string{"email", "sms"}}
	if cur != nil {
		tm = *cur
	}
	tm.DisplayName = *b.Text("display_name", 120, true)
	tm.Description = deref(b.Text("description", 1000, false))
	arr, ok := b["members"].([]any)
	if !ok || len(arr) == 0 || len(arr) > 50 {
		api.BadField("members", "members must be a list of 1 to 50 people")
	}
	tm.Members = []Member{}
	for i, x := range arr {
		o := api.AsObject(x, fmt.Sprintf("members[%d]", i))
		email := strings.ToLower(*o.Text("email", 320, true))
		if !strings.Contains(email, "@") {
			api.BadField("members", "%s is not an email address", email)
		}
		if tm.member(email) != nil {
			api.BadField("members", "%s is listed twice", email)
		}
		tm.Members = append(tm.Members, Member{Email: email, DisplayName: *o.Text("display_name", 120, true)})
	}
	tm.Head = strings.ToLower(*b.Text("head", 320, true))
	if tm.member(tm.Head) == nil {
		api.BadField("head", "the duty head must be a member")
	}
	r := b.Sub("rotation")
	anchor := anyTime(r, "anchor", true)
	hours := int(*r.Number("shift_hours", 1, 168, true))
	if !slices.Contains(shiftHours, hours) {
		api.BadField("rotation.shift_hours", "rotation.shift_hours must be one of 4, 6, 8, 12, 24, 48, 72 or 168")
	}
	order := r.IDs("order", 50)
	if len(order) == 0 {
		api.BadField("rotation.order", "rotation.order must name at least one member")
	}
	for i, e := range order {
		order[i] = strings.ToLower(e)
		if tm.member(order[i]) == nil {
			api.BadField("rotation.order", "rotation.order: %s is not a member", e)
		}
	}
	tm.Rotation = Rotation{Anchor: *anchor, ShiftHours: hours, Order: order}
	levels, ok := b["escalation"].([]any)
	if !ok || len(levels) == 0 || len(levels) > 6 {
		api.BadField("escalation", "escalation must be a ladder of 1 to 6 levels")
	}
	tm.Escalation = []Level{}
	for i, x := range levels {
		o := api.AsObject(x, fmt.Sprintf("escalation[%d]", i))
		lv := Level{AfterMinutes: *o.Number("after_minutes", 0, 24*60, true), Target: *o.OneOf("target", targets, true)}
		if lv.AfterMinutes != 0 && lv.AfterMinutes < 0.25 {
			api.BadField("escalation", "escalation: after_minutes is 0 or at least 0.25")
		}
		if i > 0 && lv.AfterMinutes <= tm.Escalation[i-1].AfterMinutes {
			api.BadField("escalation", "escalation: each level must come later than the one before")
		}
		tm.Escalation = append(tm.Escalation, lv)
	}
	if b.Has("channels") {
		tm.Channels = b.IDs("channels", 3)
		for _, ch := range tm.Channels {
			if !slices.Contains(pageChannels, ch) {
				api.BadField("channels", "channels must be among email, sms and telegram")
			}
		}
		if len(tm.Channels) == 0 {
			api.BadField("channels", "channels must name at least one channel")
		}
	}
	return tm
}
