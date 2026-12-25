package obslog

import (
	"context"
	"fmt"
	"strings"
	"sync"
	"time"
)

var reportKinds = []string{"six_hourly", "daily", "weekly", "monthly"}

// period is a report's span in the volcano's zone, [start, end), and how its data is binned.
type period struct {
	start, end time.Time
	bin        string
}

// reportPeriod: six_hourly starts at 00, 06, 12 or 18 local (slot 0–3) on the date, daily is the date, weekly the seven
// days from the date, monthly the calendar month that holds the date.
func reportPeriod(kind, date string, slot int, loc *time.Location) (period, error) {
	d, err := time.ParseInLocation("2006-01-02", date, loc)
	if err != nil {
		return period{}, fmt.Errorf("period_start must be a date (YYYY-MM-DD)")
	}
	switch kind {
	case "six_hourly":
		if slot < 0 || slot > 3 {
			return period{}, fmt.Errorf("slot must be 0, 1, 2 or 3 (00, 06, 12 or 18 local)")
		}
		s := d.Add(time.Duration(slot*6) * time.Hour)
		return period{s, s.Add(6 * time.Hour), "hour"}, nil
	case "daily":
		return period{d, d.AddDate(0, 0, 1), "hour"}, nil
	case "weekly":
		return period{d, d.AddDate(0, 0, 7), "day"}, nil
	case "monthly":
		s := time.Date(d.Year(), d.Month(), 1, 0, 0, 0, 0, loc)
		return period{s, s.AddDate(0, 1, 0), "day"}, nil
	}
	return period{}, fmt.Errorf("kind must be one of %s", strings.Join(reportKinds, ", "))
}

// bins are the period's hour or day boundaries in the zone.
func (p period) bins(loc *time.Location) []time.Time {
	var out []time.Time
	for t := p.start.In(loc); t.Before(p.end); {
		out = append(out, t)
		if p.bin == "hour" {
			t = t.Add(time.Hour)
		} else {
			t = t.AddDate(0, 0, 1)
		}
	}
	return out
}

// index is the bin an instant falls in, or -1.
func index(bins []time.Time, end, at time.Time) int {
	if len(bins) == 0 || at.Before(bins[0]) || !at.Before(end) {
		return -1
	}
	for i := len(bins) - 1; i >= 0; i-- {
		if !at.Before(bins[i]) {
			return i
		}
	}
	return -1
}

// shiftAt is the shift of a post that holds an instant: shifts of hours hours start at startHour local.
func shiftAt(post *Post, at time.Time, loc *time.Location, s *Settings) *Shift {
	hours := s.ShiftHours
	if hours <= 0 || 24%hours != 0 {
		hours = 6
	}
	local := at.In(loc)
	day := time.Date(local.Year(), local.Month(), local.Day(), 0, 0, 0, 0, loc)
	start := day.Add(time.Duration(s.ShiftStartHour) * time.Hour)
	if local.Before(start) {
		start = start.AddDate(0, 0, -1)
	}
	for !local.Before(start.Add(time.Duration(hours) * time.Hour)) {
		start = start.Add(time.Duration(hours) * time.Hour)
	}
	end := start.Add(time.Duration(hours) * time.Hour)
	id := fmt.Sprintf("sh-%s-%s", post.ID, start.Format("20060102-1504"))
	return &Shift{ID: id, PostID: post.ID, Volcano: post.Volcano, Start: start.UTC(), End: end.UTC(), Status: "open", Observers: []string{}}
}

// tzCache keeps each volcano's zone, as the events service names it, for a few minutes.
type tzCache struct {
	mu    sync.Mutex
	at    time.Time
	zones map[string]string
	names map[string]string
}

// volcanoZone is a volcano's zone and name; UTC and the id when the events service does not know it or is down.
func (s *Service) volcanoZone(ctx context.Context, volcano string) (*time.Location, string) {
	return s.zones(ctx)(volcano)
}

// zones looks volcanoes' zones up once, before a transaction.
func (s *Service) zones(ctx context.Context) func(volcano string) (*time.Location, string) {
	vs, _ := s.volcanoes(ctx)
	return func(volcano string) (*time.Location, string) {
		name, zone := volcano, ""
		for _, v := range vs {
			if v.ID == volcano {
				name, zone = v.DisplayName, v.Timezone
			}
		}
		loc, err := time.LoadLocation(zone)
		if zone == "" || err != nil {
			loc = time.UTC
		}
		return loc, name
	}
}

// volcanoes are the events service's, cached for five minutes.
func (s *Service) volcanoes(ctx context.Context) ([]Volcano, error) {
	c := &s.tzCache
	c.mu.Lock()
	if c.zones != nil && s.now().Sub(c.at) < 5*time.Minute {
		out := c.list()
		c.mu.Unlock()
		return out, nil
	}
	c.mu.Unlock()
	if s.Sources == nil {
		return nil, ErrNoSource
	}
	vs, err := s.Sources.Volcanoes(ctx)
	if err != nil {
		return nil, err
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	c.at, c.zones, c.names = s.now(), map[string]string{}, map[string]string{}
	for _, v := range vs {
		c.zones[v.ID], c.names[v.ID] = v.Timezone, v.DisplayName
	}
	return c.list(), nil
}

func (c *tzCache) list() []Volcano {
	out := make([]Volcano, 0, len(c.zones))
	for id, z := range c.zones {
		out = append(out, Volcano{ID: id, DisplayName: c.names[id], Timezone: z})
	}
	return out
}
