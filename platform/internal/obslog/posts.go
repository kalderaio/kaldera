package obslog

import (
	"math"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/openkaldera/kaldera/platform/internal/api"
	"github.com/openkaldera/kaldera/platform/internal/apierr"
)

func (s *Service) postRoutes(mux *http.ServeMux) {
	const (
		read   = "obslog.log.read"
		update = "obslog.posts.update"
		rread  = "obslog.reports.read"
	)
	s.handle(mux, "GET /v1/volcanoes", rread, func(c *call) {
		vs, err := s.volcanoes(c.Ctx())
		known := map[string]bool{}
		out := []Volcano{}
		for _, v := range vs {
			known[v.ID] = true
			out = append(out, v)
		}
		c.read(func(t tx) {
			for _, p := range allPosts(t, "") {
				if !known[p.Volcano] {
					known[p.Volcano] = true
					out = append(out, Volcano{ID: p.Volcano, DisplayName: p.Volcano, Timezone: "UTC"})
				}
			}
		})
		slices.SortFunc(out, func(a, b Volcano) int { return strings.Compare(a.DisplayName, b.DisplayName) })
		res := map[string]any{"volcanoes": out}
		if err != nil {
			res["source_error"] = partOf(err).Status
		}
		c.Reply(200, res)
	})
	s.handle(mux, "GET /v1/posts", read, func(c *call) {
		volcano := c.R.URL.Query().Get("volcano")
		zone := s.zones(c.Ctx())
		var out []postOut
		c.read(func(t tx) {
			set := getSettings(t)
			for _, p := range allPosts(t, volcano) {
				loc, _ := zone(p.Volcano)
				out = append(out, postOut{Post: p, CurrentShift: currentShift(t, p, c.Now, loc, set)})
			}
		})
		if out == nil {
			out = []postOut{}
		}
		c.Reply(200, map[string]any{"posts": out})
	})
	s.handle(mux, "GET /v1/posts/{id}", read, func(c *call) {
		zone := s.zones(c.Ctx())
		c.read(func(t tx) {
			p := mustPost(t, c.Path("id"))
			loc, _ := zone(p.Volcano)
			c.Reply(200, postOut{Post: p, CurrentShift: currentShift(t, p, c.Now, loc, getSettings(t))})
		})
	})
	s.handle(mux, "POST /v1/posts", update, func(c *call) {
		b := c.Object(false)
		p := parsePost(b, &Post{Active: true, CreatedAt: c.Now})
		p.ID = api.NewID("post")
		p.UpdatedAt, p.UpdatedBy = c.Now, c.Actor
		c.write(func(t tx) { t.Put(kPosts, p.ID, p) })
		c.Audit("create post", nameOf("observation_post", p.ID))
		c.Reply(201, postOut{Post: p})
	})
	s.handle(mux, "PUT /v1/posts/{id}", update, func(c *call) {
		b := c.Object(false)
		var p *Post
		c.write(func(t tx) {
			old := mustPost(t, c.Path("id"))
			if v, ok := b["volcano"].(string); ok && v != old.Volcano && len(entriesWhere(t, map[string]string{"post_id": old.ID}, "", 1)) > 0 {
				api.Refuse(apierr.ObslogPostHasEntries, "the post has entries: its volcano cannot change")
			}
			p = parsePost(b, old)
			p.UpdatedAt, p.UpdatedBy = c.Now, c.Actor
			t.Put(kPosts, p.ID, p)
		})
		c.Audit("update post", nameOf("observation_post", p.ID))
		c.Reply(200, postOut{Post: p})
	})
	s.handle(mux, "DELETE /v1/posts/{id}", update, func(c *call) {
		id := c.Path("id")
		c.write(func(t tx) {
			mustPost(t, id)
			if len(entriesWhere(t, map[string]string{"post_id": id}, "", 1)) > 0 {
				api.Refuse(apierr.ObslogPostHasEntries, "the post has entries and is kept: set it inactive instead")
			}
			t.Del(kPosts, id)
		})
		c.Audit("delete post", nameOf("observation_post", id))
		c.Reply(204, nil)
	})
	s.handle(mux, "GET /v1/settings", rread, func(c *call) {
		c.read(func(t tx) { c.Reply(200, getSettings(t)) })
	})
	s.handle(mux, "PUT /v1/settings", update, func(c *call) {
		b := c.Object(false)
		var out *Settings
		c.write(func(t tx) {
			out = parseSettings(b, getSettings(t))
			at := c.Now
			out.UpdatedAt, out.UpdatedBy = &at, c.Actor
			t.Put(kSettings, "settings", out)
		})
		c.Audit("update settings", api.Platform, "shift_hours", out.ShiftHours, "groups", len(out.BroadcastGroups))
		c.Reply(200, out)
	})
}

func mustPost(t tx, id string) *Post {
	p, ok := getPost(t, id)
	if !ok {
		api.NotFound("post", id)
	}
	return p
}

// currentShift is the post's shift now: the stored one when it has entries, else the one that would open.
func currentShift(t tx, p *Post, now time.Time, loc *time.Location, set *Settings) *Shift {
	sh := shiftAt(p, now, loc, set)
	if stored, ok := getShift(t, sh.ID); ok {
		return stored
	}
	return sh
}

func parsePost(b map[string]any, base *Post) *Post {
	p := *base
	optString(b, "volcano", &p.Volcano, nil)
	optString(b, "display_name", &p.DisplayName, nil)
	p.DisplayName = strings.TrimSpace(p.DisplayName)
	if p.Volcano == "" {
		api.Required("volcano")
	}
	if p.DisplayName == "" || utf8Len(p.DisplayName) > 80 {
		api.BadField("display_name", "display_name is required, at most 80 characters")
	}
	optNumber(b, "lat", &p.Lat)
	optNumber(b, "lon", &p.Lon)
	optNumber(b, "elevation_m", &p.ElevationM)
	optNumber(b, "distance_km", &p.DistanceKm)
	if (p.Lat == nil) != (p.Lon == nil) || (p.Lat != nil && (math.Abs(*p.Lat) > 90 || math.Abs(*p.Lon) > 180)) {
		api.Bad("lat and lon go together, within ±90 and ±180")
	}
	if p.DistanceKm != nil && (*p.DistanceKm <= 0 || *p.DistanceKm > 200) {
		api.BadField("distance_km", "distance_km must be between 0 and 200")
	}
	if v, ok := b["view_azimuth_deg"]; ok {
		f, isNum := v.(float64)
		if !isNum || f < 0 || f >= 360 {
			api.BadField("view_azimuth_deg", "view_azimuth_deg must be at least 0 and below 360")
		}
		p.ViewAzimuthDeg = f
	}
	optString(b, "camera_sid", &p.CameraSID, nil)
	optString(b, "notes", &p.Notes, nil)
	optBool(b, "active", &p.Active)
	return &p
}

func parseSettings(b map[string]any, base *Settings) *Settings {
	s := *base
	if v, ok := b["shift_hours"]; ok {
		f, isNum := v.(float64)
		if !isNum || !slices.Contains([]float64{4, 6, 8, 12, 24}, f) {
			api.BadField("shift_hours", "shift_hours must be 4, 6, 8, 12 or 24")
		}
		s.ShiftHours = int(f)
	}
	if v, ok := b["shift_start_hour"]; ok {
		f, isNum := v.(float64)
		if !isNum || f < 0 || f > 23 || f != math.Trunc(f) {
			api.BadField("shift_start_hour", "shift_start_hour must be a whole hour from 0 to 23")
		}
		s.ShiftStartHour = int(f)
	}
	optString(b, "broadcast_priority", &s.BroadcastPriority, []string{"routine", "advisory"})
	if v, ok := b["broadcast_groups"]; ok {
		list, isList := v.([]any)
		if !isList || len(list) > 50 {
			api.BadField("broadcast_groups", "broadcast_groups must be a list of at most 50 group ids")
		}
		s.BroadcastGroups = []string{}
		for _, x := range list {
			id, isStr := x.(string)
			if !isStr || id == "" {
				api.BadField("broadcast_groups", "broadcast_groups must hold group ids")
			}
			if !slices.Contains(s.BroadcastGroups, id) {
				s.BroadcastGroups = append(s.BroadcastGroups, id)
			}
		}
	}
	return &s
}
